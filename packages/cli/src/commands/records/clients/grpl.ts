import { CliValidationError } from '../../../errors.js';
import { isBrokenPipeError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import {
  renderGrplRootHelp,
  runGrplAuthSubcommand,
  runGrplBridgeSubcommand,
  runGrplDownloadSubcommand,
  runGrplGetSubcommand,
  runGrplSearchSubcommand,
  runGrplUrlSubcommand,
} from './grpl/commands.js';
import { redactGrplSecrets } from './grpl/session.js';
import { type GrplCommandOverrides, GrplError } from './grpl/types.js';

export type { GrplCommandOverrides } from './grpl/types.js';

export function createGrplCommand(overrides?: GrplCommandOverrides): RecordHandler {
  return async (args, ctx): Promise<RecordCommandOutcome> => {
    const trackedSecrets = new Set<string>();
    const envCookie = ctx.env['KINLOOM_GRPL_COOKIE']?.trim();
    if (envCookie) {
      trackedSecrets.add(envCookie);
    }
    const trackSecret = (secret: string | undefined): void => {
      const trimmed = secret?.trim();
      if (trimmed) {
        trackedSecrets.add(trimmed);
      }
    };
    const wantsJson = args.includes('--json');

    try {
      if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
        return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderGrplRootHelp()) };
      }

      const [rawSubcmd = '', ...rest] = args;
      const subcmd = rawSubcmd.trim().toLowerCase();

      switch (subcmd) {
        case 'auth':
          return await runGrplAuthSubcommand(rest, ctx, overrides, trackSecret);
        case '_bridge':
          return await runGrplBridgeSubcommand(rest, ctx, overrides);
        case 'search':
          return await runGrplSearchSubcommand(rest, ctx, overrides, trackSecret);
        case 'get':
          return await runGrplGetSubcommand(rest, ctx, overrides, trackSecret);
        case 'download':
          return await runGrplDownloadSubcommand(rest, ctx, overrides, trackSecret);
        case 'url':
          return await runGrplUrlSubcommand(rest, ctx);
        default:
          throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom grpl --script-help'.`);
      }
    } catch (err: unknown) {
      if (isBrokenPipeError(err)) {
        return { exitCode: 0, bytesOut: 0 };
      }
      const secrets = [...trackedSecrets];
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = redactGrplSecrets(rawMessage, secrets);

      if (err instanceof GrplError) {
        const payload = {
          ok: false as const,
          error_code: err.errorCode,
          requires_interactive_human: err.requiresInteractiveHuman,
          message: safeMessage,
          ...(err.actionRequired ? { action_required: err.actionRequired } : {}),
          ...(err.status !== undefined ? { status: err.status } : {}),
        };
        if (wantsJson) {
          return { exitCode: err.exitCode, bytesOut: emitJsonStdout(ctx.io, payload) };
        }
        ctx.io.stderr(`Error [${err.errorCode}]: ${safeMessage}`);
        return { exitCode: err.exitCode, bytesOut: 0 };
      }

      if (err instanceof CliValidationError) {
        if (wantsJson) {
          return {
            exitCode: 2,
            bytesOut: emitJsonStdout(ctx.io, {
              ok: false,
              error_code: 'INVALID_ARGUMENT',
              requires_interactive_human: false,
              message: safeMessage,
            }),
          };
        }
        ctx.io.stderr(`Error: ${safeMessage}`);
        return { exitCode: 2, bytesOut: 0 };
      }

      const exitCode = err instanceof RecordRuntimeError ? err.exitCode : 1;
      if (wantsJson) {
        return {
          exitCode,
          bytesOut: emitJsonStdout(ctx.io, {
            ok: false,
            error_code: 'TRANSPORT_ERROR',
            requires_interactive_human: false,
            message: safeMessage,
          }),
        };
      }
      ctx.io.stderr(`Error: ${safeMessage}`);
      return { exitCode, bytesOut: 0 };
    }
  };
}

export const runGrplCommand: RecordHandler = createGrplCommand();

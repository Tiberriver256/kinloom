import { type CliExitCode, CliValidationError, EXIT_ERROR, EXIT_OK } from '../errors.js';
import {
  type CliDispatchContext,
  type CliIo,
  requireStringFlag,
  safeParseArgs,
  writeRenderedOutput,
} from './types.js';

export {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  EXIT_ERROR,
  EXIT_OK,
  requireStringFlag,
  safeParseArgs,
  writeRenderedOutput,
};

export interface MeasuredRenderedResult {
  readonly rendered: string;
}

export interface RunMeasuredCommandOptions<TResult extends MeasuredRenderedResult> {
  readonly subcmd: string;
  readonly personId?: string | null | undefined;
  readonly getExitCode?: ((result: TResult) => CliExitCode) | undefined;
  readonly getBytesOut?: ((result: TResult) => number) | undefined;
}

export function bindSignedIntFlags(args: readonly string[], flagNames: readonly string[]): string[] {
  const flags = new Set(flagNames);
  const bound: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const next = args[index + 1];
    if (flags.has(arg) && next !== undefined && /^-?\d+$/.test(next)) {
      bound.push(`${arg}=${next}`);
      index += 1;
      continue;
    }
    bound.push(arg);
  }
  return bound;
}

export function parseOptionalStrictIntFlag(value: string | undefined, flagName: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CliValidationError(`Option \`${flagName}\` must be an integer.`);
  }
  return Number.parseInt(trimmed, 10);
}

export function parseOptionalNonNegativeIntFlag(
  value: string | undefined,
  flagName: string,
  errorMessage?: string
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliValidationError(errorMessage ?? `Option \`${flagName}\` must be a non-negative integer.`);
  }
  return Number.parseInt(trimmed, 10);
}

export async function runMeasuredRenderedCommand<TResult extends MeasuredRenderedResult>(
  io: CliIo,
  options: RunMeasuredCommandOptions<TResult>,
  run: () => Promise<TResult> | TResult
): Promise<CliExitCode> {
  const { measureCommand } = await import('../commands/ops/telemetry.js');
  const resolveExitCode = (res: TResult): CliExitCode =>
    options.getExitCode ? options.getExitCode(res) : EXIT_OK;
  const result = await measureCommand(
    {
      subcmd: options.subcmd,
      ...(options.personId !== undefined ? { personId: options.personId } : {}),
      extractResultMeta: (res) => ({
        ...(options.personId !== undefined ? { personId: options.personId } : {}),
        exitCode: resolveExitCode(res),
        bytesOut: options.getBytesOut ? options.getBytesOut(res) : Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    async () => run()
  );
  writeRenderedOutput(io, result.rendered);
  return resolveExitCode(result);
}

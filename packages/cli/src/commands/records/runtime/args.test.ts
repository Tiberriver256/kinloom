import { describe, expect, it } from 'vitest';
import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  endYearOptionSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringListOption,
  getStringOption,
  jsonOptionSpec,
  limitOptionSpec,
  mergeSearchQuery,
  normalizeCommaSplitArgs,
  offlineOptionSpec,
  pageOptionSpec,
  parseCommandArgs,
  parseCommandArgsOrHelp,
  queryOptionSpec,
  resolveSearchQuery,
  resolveSubcommandAlias,
  startYearOptionSpec,
  validateYearNumberOption,
  validateYearStringOption,
} from './args.js';

describe('records runtime args parser', () => {
  const sampleSpec: CommandParseSpec = {
    options: [
      { key: 'limit', kind: 'integer', flags: ['--limit', '--rows', '-n'], min: 1, max: 100, default: 20 },
      { key: 'score', kind: 'number', flags: ['--score'], min: 0 },
      {
        key: 'format',
        kind: 'string',
        flags: ['--format', '-f'],
        choices: ['json', 'text'],
        default: 'text',
      },
      { key: 'tag', kind: 'string', flags: ['--tag', '-t'], multiple: true },
      { key: 'json', kind: 'boolean', flags: ['--json', '-j'] },
      { key: 'exact', kind: 'boolean', flags: ['--exact'], negatable: true, default: false },
      { key: 'verbose', kind: 'boolean', flags: ['-v'] },
    ],
    allowPositionals: true,
    minPositionals: 0,
    commaSplitFlags: ['--box', '--pages'],
  };

  it('parses aliases, short flags, equals syntax, repeatable options, and negatable booleans', () => {
    const parsed = parseCommandArgs(
      [
        '--rows',
        '15',
        '--format=json',
        '-t',
        'census',
        '--tag=birth',
        '-vj',
        '--exact',
        '--score',
        '0.75',
        'Abraham',
        'Lincoln',
      ],
      sampleSpec
    );
    expect(parsed.helpRequested).toBe(false);
    expect(getNumberOption(parsed, 'limit')).toBe(15);
    expect(getNumberOption(parsed, 'score')).toBe(0.75);
    expect(getStringOption(parsed, 'format')).toBe('json');
    expect(getStringListOption(parsed, 'tag')).toEqual(['census', 'birth']);
    expect(getBooleanOption(parsed, 'json')).toBe(true);
    expect(getBooleanOption(parsed, 'verbose')).toBe(true);
    expect(getBooleanOption(parsed, 'exact')).toBe(true);
    expect(parsed.positionals).toEqual(['Abraham', 'Lincoln']);

    const negated = parseCommandArgs(['--exact', '--no-exact'], sampleSpec);
    expect(getBooleanOption(negated, 'exact')).toBe(false);
  });

  it('supports short flags with attached values and -- separator', () => {
    const parsed = parseCommandArgs(['-n10', '-f=json', '--', '--not-a-flag', '-5'], sampleSpec);
    expect(getNumberOption(parsed, 'limit')).toBe(10);
    expect(getStringOption(parsed, 'format')).toBe('json');
    expect(parsed.positionals).toEqual(['--not-a-flag', '-5']);
  });

  it('detects --help and -h immediately', () => {
    expect(parseCommandArgs(['--help'], sampleSpec).helpRequested).toBe(true);
    expect(parseCommandArgs(['-h'], sampleSpec).helpRequested).toBe(true);
    expect(parseCommandArgs(['-vh'], sampleSpec).helpRequested).toBe(true);
  });

  it('throws CliValidationError (exit 2) for invalid values, ranges, choices, and unknown flags', () => {
    expect(() => parseCommandArgs(['--limit', '0'], sampleSpec)).toThrow(CliValidationError);
    expect(() => parseCommandArgs(['--limit', 'abc'], sampleSpec)).toThrow(CliValidationError);
    expect(() => parseCommandArgs(['--format', 'xml'], sampleSpec)).toThrow(CliValidationError);
    expect(() => parseCommandArgs(['--unknown'], sampleSpec)).toThrow(CliValidationError);
    expect(() => parseCommandArgs(['--limit'], sampleSpec)).toThrow(CliValidationError);
  });

  it('normalizes shell-split comma arguments for listed flags', () => {
    expect(
      normalizeCommaSplitArgs(
        ['--box', '10,', '20,', '30,', '40', '--pages=1-3,', '5', 'scan.jpg'],
        new Set(['--box', '--pages'])
      )
    ).toEqual(['--box', '10,20,30,40', '--pages=1-3,5', 'scan.jpg']);
  });

  it('resolves subcommand aliases and formats usage text', () => {
    expect(resolveSubcommandAlias('show', { show: 'get', metadata: 'get' })).toBe('get');
    expect(resolveSubcommandAlias('SEARCH', { show: 'get' })).toBe('search');

    const usage = formatCommandUsage({
      usage: 'kinloom sample [options]',
      summary: 'Run sample search.',
      options: sampleSpec.options,
      subcommands: [{ name: 'search', summary: 'Search records' }],
    });
    expect(usage).toContain('Usage: kinloom sample [options]');
    expect(usage).toContain('--exact, --no-exact');
    expect(usage).toContain('search');
  });

  it('merges and resolves search queries from positionals and --query flag', () => {
    expect(mergeSearchQuery(['  Concord  ', '', '  NH '], undefined)).toBe('Concord NH');
    expect(mergeSearchQuery(['NH'], '  Concord  ')).toBe('Concord NH');
    expect(mergeSearchQuery([], '   ')).toBe('');

    expect(resolveSearchQuery(['Lincoln'], 'Abraham', 'kinloom sample search "Abraham Lincoln"')).toBe(
      'Abraham Lincoln'
    );
    expect(resolveSearchQuery(["O'Connor & Sons", 'café'], 'query=1', 'kinloom sample search "test"')).toBe(
      "query=1 O'Connor & Sons café"
    );
    expect(() => resolveSearchQuery(['  ', ''], undefined, 'kinloom sample search "Concord"')).toThrowError(
      new CliValidationError('Missing search query. Example: kinloom sample search "Concord"')
    );
  });

  it('validates four-digit YYYY year options for both string and number return types', () => {
    expect(validateYearStringOption(undefined, '--from')).toBeUndefined();
    expect(validateYearStringOption(' 1880 ', '--from')).toBe('1880');
    expect(validateYearStringOption('', '--from')).toBeUndefined();
    expect(() => validateYearStringOption('   ', '--from')).toThrowError(
      new CliValidationError("Invalid --from value '   ' (expected 4-digit YYYY).")
    );

    expect(validateYearStringOption('   ', '--year', { emptyBehavior: 'ignore-blank' })).toBeUndefined();
    expect(validateYearStringOption('', '--year', { emptyBehavior: 'ignore-blank' })).toBeUndefined();

    expect(() =>
      validateYearStringOption('', '--start-year', { emptyBehavior: 'reject-empty' })
    ).toThrowError(new CliValidationError("Invalid --start-year value '' (expected 4-digit YYYY)."));

    expect(() => validateYearStringOption('189', '--from')).toThrow(CliValidationError);
    expect(() => validateYearStringOption('18901', '--from')).toThrow(CliValidationError);
    expect(() => validateYearStringOption('abcd', '--from')).toThrow(CliValidationError);
    expect(() => validateYearStringOption('NaN', '--from')).toThrow(CliValidationError);
    expect(() => validateYearStringOption('-1900', '--from')).toThrow(CliValidationError);
    expect(() => validateYearStringOption('19.5', '--from')).toThrow(CliValidationError);

    expect(validateYearNumberOption(undefined, '--start-year')).toBeUndefined();
    expect(validateYearNumberOption('', '--start-year')).toBeUndefined();
    expect(validateYearNumberOption(' 1905 ', '--start-year')).toBe(1905);
    expect(() => validateYearNumberOption('19x5', '--start-year')).toThrowError(
      new CliValidationError("Invalid --start-year value '19x5' (expected 4-digit YYYY).")
    );
    expect(() => validateYearNumberOption('NaN', '--start-year')).toThrow(CliValidationError);
  });

  it('builds reusable option specs with sensible defaults and explicit overrides', () => {
    expect(queryOptionSpec()).toEqual({
      key: 'queryOpt',
      kind: 'string',
      flags: ['--query', '-q'],
      metavar: 'QUERY',
      help: 'Search terms.',
    });
    expect(
      queryOptionSpec({ flags: ['--query', '--filter', '-q'], metavar: 'TEXT', help: 'Filter.' })
    ).toEqual({
      key: 'queryOpt',
      kind: 'string',
      flags: ['--query', '--filter', '-q'],
      metavar: 'TEXT',
      help: 'Filter.',
    });

    expect(startYearOptionSpec()).toMatchObject({
      key: 'startYear',
      kind: 'string',
      flags: ['--start-year', '--from'],
      metavar: 'YYYY',
    });
    expect(
      startYearOptionSpec({ key: 'from', kind: 'integer', flags: ['--from'], min: 1000, max: 2100 })
    ).toMatchObject({
      key: 'from',
      kind: 'integer',
      flags: ['--from'],
      min: 1000,
      max: 2100,
    });

    expect(endYearOptionSpec()).toMatchObject({
      key: 'endYear',
      kind: 'string',
      flags: ['--end-year', '--to'],
      metavar: 'YYYY',
    });
    expect(endYearOptionSpec({ key: 'to', flags: ['--to'], help: 'Custom end.' })).toMatchObject({
      key: 'to',
      flags: ['--to'],
      help: 'Custom end.',
    });

    expect(limitOptionSpec()).toEqual({
      key: 'limit',
      kind: 'integer',
      flags: ['--limit', '-n'],
      min: 1,
      max: 100,
      default: 10,
      metavar: 'N',
      help: 'Maximum results to return (1..100, default: 10).',
    });
    expect(limitOptionSpec({ max: 50, default: 20 })).toMatchObject({
      min: 1,
      max: 50,
      default: 20,
      help: 'Maximum results to return (1..50, default: 20).',
    });

    expect(pageOptionSpec()).toEqual({
      key: 'page',
      kind: 'integer',
      flags: ['--page'],
      min: 1,
      default: 1,
      metavar: 'N',
      help: '1-based page number (default: 1).',
    });
    expect(pageOptionSpec({ min: 0, max: 500, default: 0 })).toMatchObject({
      min: 0,
      max: 500,
      default: 0,
      help: '0-based page number (default: 0).',
    });

    expect(jsonOptionSpec()).toEqual({
      key: 'asJson',
      kind: 'boolean',
      flags: ['--json'],
      help: 'Emit structured JSON output.',
    });
    expect(offlineOptionSpec()).toEqual({
      key: 'offline',
      kind: 'boolean',
      flags: ['--offline'],
      help: 'Emit offline results without making HTTP requests.',
    });
    expect(offlineOptionSpec({ help: 'Use offline fixtures.' }).help).toBe('Use offline fixtures.');

    const strippedLimit = limitOptionSpec({
      flags: ['--limit'],
      min: undefined,
      max: undefined,
      default: undefined,
      metavar: undefined,
      help: 'Custom unbounded limit.',
    });
    expect(strippedLimit).toEqual({
      key: 'limit',
      kind: 'integer',
      flags: ['--limit'],
      help: 'Custom unbounded limit.',
    });
    expect('min' in strippedLimit).toBe(false);
    expect('max' in strippedLimit).toBe(false);
    expect('default' in strippedLimit).toBe(false);
    expect('metavar' in strippedLimit).toBe(false);

    const strippedPage = pageOptionSpec({ default: undefined, metavar: undefined });
    expect('default' in strippedPage).toBe(false);
    expect('metavar' in strippedPage).toBe(false);
  });

  it('parses args or emits formatted usage with exit code 0 when help is requested', () => {
    const spec: CommandParseSpec = {
      options: [queryOptionSpec(), limitOptionSpec({ max: 50 }), jsonOptionSpec()],
      allowPositionals: true,
    };
    const stdout: string[] = [];
    const ctx = {
      io: {
        stdout: (line: string) => stdout.push(line),
        stderr: () => {},
      },
    };

    const helpResult = parseCommandArgsOrHelp(
      ['--help'],
      spec,
      { usage: 'kinloom demo search [QUERY]', summary: 'Search demo archive.' },
      ctx
    );
    expect(helpResult.ok).toBe(false);
    if (!helpResult.ok) {
      expect(helpResult.outcome.exitCode).toBe(0);
      expect(helpResult.outcome.bytesOut).toBeGreaterThan(0);
    }
    expect(stdout.join('\n')).toContain('Usage: kinloom demo search [QUERY]');
    expect(stdout.join('\n')).toContain('--limit, -n <N>');

    let rendererCalls = 0;
    const renderCustomHelp = () => {
      rendererCalls += 1;
      return 'Usage: custom help output';
    };
    const okWithRenderer = parseCommandArgsOrHelp(['Concord'], spec, renderCustomHelp, ctx);
    expect(okWithRenderer.ok).toBe(true);
    expect(rendererCalls).toBe(0);

    stdout.length = 0;
    const helpWithRenderer = parseCommandArgsOrHelp(['--help'], spec, renderCustomHelp, ctx);
    expect(helpWithRenderer.ok).toBe(false);
    expect(rendererCalls).toBe(1);
    expect(stdout.join('\n')).toBe('Usage: custom help output');

    const okResult = parseCommandArgsOrHelp(
      ['Concord', '--limit', '5', '--json'],
      spec,
      { usage: 'kinloom demo search [QUERY]', summary: 'Search demo archive.' },
      ctx
    );
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.parsed.positionals).toEqual(['Concord']);
      expect(getNumberOption(okResult.parsed, 'limit')).toBe(5);
      expect(getBooleanOption(okResult.parsed, 'asJson')).toBe(true);
    }
  });
});

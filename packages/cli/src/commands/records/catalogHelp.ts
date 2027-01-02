import { RECORD_COMMAND_CATEGORIES, RECORD_COMMAND_SPECS } from './registry.js';

export function formatRecordCommandsHelp(): string {
  const maxNameWidth = Math.max(...RECORD_COMMAND_SPECS.map((s) => s.command.length)) + 2;
  const sections: string[] = [];

  for (const category of RECORD_COMMAND_CATEGORIES) {
    const specs = RECORD_COMMAND_SPECS.filter((s) => s.category === category.id);
    if (specs.length === 0) {
      continue;
    }

    const lines: string[] = [`${category.heading}:`];
    for (const spec of specs) {
      const padded = spec.command.padEnd(maxNameWidth);
      const summary = spec.summary.trim() || spec.command;
      const tags: string[] = [];
      if (spec.aliases.length > 0) {
        tags.push(`alias: ${spec.aliases.join(', ')}`);
      }
      if (spec.interactiveAuth) {
        tags.push('interactive browser login required');
      }
      if (spec.kind === 'guide-only') {
        tags.push('guide');
      }
      const suffix = tags.length > 0 ? ` (${tags.join(', ')})` : '';
      lines.push(`  ${padded}${summary}${suffix}`);
    }
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
}

export function formatRecordsDiscoveryHelp(): string {
  return `Usage: kinloom records [command] [args...]

Discover or invoke all federal, state, international, directory, and media/OCR record commands.

${formatRecordCommandsHelp()}

Examples:
  kinloom records                                List all record commands by category
  kinloom records --help                         Show this usage and command catalog
  kinloom records --json                         Emit the record command catalog as JSON
  kinloom records nara aad --help                Forward directly to \`kinloom nara aad --help\`
  kinloom records openarchieven search --help    Forward directly to \`kinloom openarchieven search --help\`

Options:
  --json      Emit the grouped record command catalog as JSON
  -h, --help  Show this help message`;
}

export function buildRecordsCatalogJson(): {
  readonly categories: readonly { readonly id: string; readonly heading: string }[];
  readonly commands: readonly {
    readonly command: string;
    readonly aliases: readonly string[];
    readonly category: string;
    readonly kind: 'native' | 'guide-only';
    readonly interactiveAuth: boolean;
    readonly summary: string;
  }[];
} {
  return {
    categories: RECORD_COMMAND_CATEGORIES.map((cat) => ({ id: cat.id, heading: cat.heading })),
    commands: RECORD_COMMAND_SPECS.map((spec) => ({
      command: spec.command,
      aliases: [...spec.aliases],
      category: spec.category,
      kind: spec.kind,
      interactiveAuth: Boolean(spec.interactiveAuth),
      summary: spec.summary,
    })),
  };
}

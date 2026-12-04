export type AiClientGuideId = 'claude' | 'chatgpt' | 'grok' | 'muse' | 'gemini';

export interface AiClientGuide {
  readonly id: AiClientGuideId;
  readonly name: string;
  readonly shortBadge: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly chatPastePrompt?: (archiveTitle: string, endpointUrl: string) => string;
  readonly cliSnippet?: (archiveTitle: string, endpointUrl: string) => string;
  readonly note?: string;
}

export const AI_CLIENT_GUIDES: readonly AiClientGuide[] = [
  {
    id: 'claude',
    name: 'Claude',
    shortBadge: 'Web & Desktop',
    summary: 'Connect in three clicks from Claude settings using your archive address.',
    steps: [
      'Open Claude and go to Customize → Connectors → + Add → Add custom connector.',
      'Give it your archive’s name and paste the archive address shown above.',
      'Finish sign-in when prompted, then turn the connector on from the + menu in any chat.',
    ],
    note: 'Works on Claude Free (1 custom connector), Pro, Max, Team, and Enterprise plans.',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    shortBadge: 'Web',
    summary: 'Add this archive as a read-only plugin inside ChatGPT on the web.',
    steps: [
      'Open ChatGPT on the web and go to Plugins → + → Add custom MCP server.',
      'Enter your archive’s name, paste the archive address shown above, and choose Sign in (or No authentication for public archives).',
      'Click Create as a plugin, then mention the archive in a chat to ask questions about family history.',
    ],
    note: 'All tools are marked read-only so ChatGPT cannot alter your family records.',
  },
  {
    id: 'grok',
    name: 'Grok',
    shortBadge: 'Web, Mobile & Bot',
    summary: 'Add through Grok Connectors or simply paste a one-line message into Grok Bot.',
    steps: [
      'Open grok.com/connectors and choose New Connector → Custom (or paste the setup message below directly into Grok Bot).',
      'Paste the archive address shown above and complete sign-in if prompted.',
      'Start asking questions about ancestors, historical places, or family relationships.',
    ],
    chatPastePrompt: (_archiveTitle, endpointUrl) => `Add this MCP server: ${endpointUrl}`,
    note: 'Available on all Grok plans, including Free.',
  },
  {
    id: 'muse',
    name: 'Meta Muse',
    shortBadge: 'Web, Mobile & WhatsApp',
    summary: 'The easiest option: copy the short message below and send it in a Meta Muse chat.',
    steps: [
      'Click "Copy Setup Message" below and paste it into any Meta Muse conversation.',
      'Tap the secure connect link that Meta Muse replies with.',
      'Sign in if prompted, then ask Meta Muse about anyone in your family history.',
    ],
    chatPastePrompt: (archiveTitle, endpointUrl) =>
      [
        'Create a Custom Connector for a new remote MCP server, then connect to it:',
        `Name: ${archiveTitle}`,
        'Transport: remote streamable HTTP',
        `URL: ${endpointUrl}`,
        'Auth: OAuth',
      ].join('\n'),
    note: 'You can also add it manually under Settings → Connectors → Add custom connector.',
  },
  {
    id: 'gemini',
    name: 'Gemini (CLI)',
    shortBadge: 'Power User / Terminal',
    summary: 'Connect from Google’s Gemini CLI using a single command or your ~/.gemini/settings.json file.',
    steps: [
      'Open your terminal where Gemini CLI is installed.',
      'Add the server block below to ~/.gemini/settings.json (note the httpUrl field for remote servers).',
      'Restart Gemini CLI and run /mcp to verify the connection.',
    ],
    cliSnippet: (archiveTitle, endpointUrl) => {
      const key =
        archiveTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'kinloom-archive';
      return JSON.stringify(
        {
          mcpServers: {
            [key]: {
              httpUrl: endpointUrl,
            },
          },
        },
        null,
        2
      );
    },
    note: 'Consumer Gemini web/mobile apps do not yet provide a custom remote connector box; Gemini CLI supports remote servers today.',
  },
];

export function resolveAiAssistantEndpointUrl(
  mcpEndpointUrl: string | undefined,
  originFallback: string
): string {
  const trimmed = mcpEndpointUrl?.trim();
  if (trimmed) {
    return trimmed;
  }
  const base = originFallback.replace(/\/+$/, '');
  return base ? `${base}/mcp` : '/mcp';
}

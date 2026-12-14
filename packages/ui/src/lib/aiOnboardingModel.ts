import type { ArchiveMcpAuthMode } from '@kinloom/core';
import { ADMIN_TAB_LABELS, KINLOOM_VOCABULARY } from './vocabulary.js';

export type AiClientGuideId = 'claude' | 'chatgpt' | 'grok' | 'muse' | 'gemini';

export interface AiClientGuide {
  readonly id: AiClientGuideId;
  readonly name: string;
  readonly shortBadge: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly chatPastePrompt?: (
    archiveTitle: string,
    endpointUrl: string,
    authMode: ArchiveMcpAuthMode
  ) => string;
  readonly cliSnippet?: (archiveTitle: string, endpointUrl: string, authMode: ArchiveMcpAuthMode) => string;
  readonly note?: string;
}

export function getAiClientGuides(authMode: ArchiveMcpAuthMode): readonly AiClientGuide[] {
  const isBearer = authMode === 'bearer';
  const isOauth = authMode === 'oauth';

  return [
    {
      id: 'claude',
      name: 'Claude',
      shortBadge: 'Web & Desktop',
      summary: isBearer
        ? 'Connect from Claude settings using your archive address and a read-only access token.'
        : isOauth
          ? 'Connect from Claude settings using your archive address and archive sign-in.'
          : 'Connect from Claude settings using your archive address — no sign-in needed.',
      steps: isBearer
        ? [
            'Open Claude and go to Customize → Connectors → + Add → Add custom connector.',
            'Give it your archive’s name, paste the archive address shown above, and choose No sign in.',
            'Add a Request Header named Authorization with the value Bearer <your access token>, save, and enable it from the + menu in any chat.',
          ]
        : isOauth
          ? [
              'Open Claude and go to Customize → Connectors → + Add → Add custom connector.',
              'Give it your archive’s name and paste the archive address shown above.',
              'Finish sign-in when prompted, then turn the connector on from the + menu in any chat.',
            ]
          : [
              'Open Claude and go to Customize → Connectors → + Add → Add custom connector.',
              'Give it your archive’s name, paste the archive address shown above, and choose No sign in.',
              'Save the connector, then turn it on from the + menu in any chat.',
            ],
      note: 'Works on Claude Free (1 custom connector), Pro, Max, Team, and Enterprise plans.',
    },
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      shortBadge: 'Web',
      summary: isBearer
        ? 'ChatGPT on the web currently supports OAuth sign-in or open public archives (no static token box).'
        : 'Add this archive as a read-only plugin inside ChatGPT on the web.',
      steps: isBearer
        ? [
            'This archive currently authenticates AI assistants with a read-only access token, which ChatGPT’s web connector dialog does not accept directly.',
            `To use ChatGPT on the web, a site administrator can either enable archive sign-in in ${KINLOOM_VOCABULARY.nav.siteSettings} → ${ADMIN_TAB_LABELS.plugins} or (for public archives) allow anonymous read-only access.`,
            'In the meantime, Claude, Grok, Meta Muse, and Gemini CLI all work immediately with your read-only access token.',
          ]
        : [
            'Open ChatGPT on the web and go to Plugins → + → Add custom MCP server.',
            isOauth
              ? 'Enter your archive’s name, paste the archive address shown above, and choose OAuth sign-in.'
              : 'Enter your archive’s name, paste the archive address shown above, and choose No authentication.',
            'Select Create as a plugin, then mention the archive in a chat to ask questions about family history.',
          ],
      note: 'All tools are marked read-only so ChatGPT cannot alter your family records.',
    },
    {
      id: 'grok',
      name: 'Grok',
      shortBadge: 'Web, Mobile & Bot',
      summary: 'Add through Grok Connectors or paste a one-line message into Grok Bot.',
      steps: isBearer
        ? [
            'Open grok.com/connectors and choose New Connector → Custom (or paste the setup message below into Grok Bot).',
            'Paste the archive address shown above and enter your read-only access token when prompted for credentials.',
            'Start asking questions about ancestors, historical places, or family relationships.',
          ]
        : [
            'Open grok.com/connectors and choose New Connector → Custom (or paste the setup message below directly into Grok Bot).',
            isOauth
              ? 'Paste the archive address shown above and complete sign-in when prompted.'
              : 'Paste the archive address shown above (no sign-in needed).',
            'Start asking questions about ancestors, historical places, or family relationships.',
          ],
      chatPastePrompt: (_archiveTitle, endpointUrl, mode) =>
        mode === 'bearer'
          ? `Add this MCP server (uses a Bearer token): ${endpointUrl}`
          : `Add this MCP server: ${endpointUrl}`,
      note: 'Available on all Grok plans, including Free.',
    },
    {
      id: 'muse',
      name: 'Meta Muse',
      shortBadge: 'Web, Mobile & WhatsApp',
      summary: 'The easiest option: copy the short message below and send it in a Meta Muse chat.',
      steps: isBearer
        ? [
            'Select "Copy Setup Message" below and paste it into any Meta Muse conversation.',
            'Select the secure page link Meta Muse replies with and enter your read-only access token.',
            'Once saved, Meta Muse will wire up the connector and you can ask about anyone in your family history.',
          ]
        : isOauth
          ? [
              'Select "Copy Setup Message" below and paste it into any Meta Muse conversation.',
              'Select the secure connect link that Meta Muse replies with.',
              'If Meta Muse asks for a Client ID, enter "meta-muse" (no Client Secret is needed), then sign in with your normal Kinloom archive account.',
              'Ask Meta Muse about anyone in your family history.',
            ]
          : [
              'Select "Copy Setup Message" below and paste it into any Meta Muse conversation.',
              'Confirm the connection when Meta Muse replies (no sign-in or token required).',
              'Ask Meta Muse about anyone in your family history.',
            ],
      chatPastePrompt: (archiveTitle, endpointUrl, mode) =>
        [
          'Create a Custom Connector for a new remote MCP server, then connect to it:',
          `Name: ${archiveTitle}`,
          'Transport: remote streamable HTTP',
          `URL: ${endpointUrl}`,
          `Auth: ${mode === 'oauth' ? 'OAuth' : mode === 'bearer' ? 'Bearer token' : 'None'}`,
        ].join('\n'),
      note: 'You can also add it manually under Settings → Connectors → Add custom connector.',
    },
    {
      id: 'gemini',
      name: 'Gemini (CLI)',
      shortBadge: 'Power User / Terminal',
      summary: 'Connect from Google’s Gemini CLI using your ~/.gemini/settings.json file.',
      steps: [
        'Open your terminal where Gemini CLI is installed.',
        isBearer
          ? 'Add the server block below to ~/.gemini/settings.json and replace <PASTE_KLM_TOKEN> with your read-only access token (note the httpUrl field for remote servers).'
          : 'Add the server block below to ~/.gemini/settings.json (note the httpUrl field for remote servers).',
        isOauth
          ? 'Restart Gemini CLI, run /mcp, and complete the browser OAuth sign-in prompt with your normal Kinloom archive account.'
          : 'Restart Gemini CLI and run /mcp to verify the connection.',
      ],
      cliSnippet: (archiveTitle, endpointUrl, mode) => {
        const key =
          archiveTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'kinloom-archive';
        const serverConfig =
          mode === 'bearer'
            ? {
                httpUrl: endpointUrl,
                headers: {
                  Authorization: 'Bearer <PASTE_KLM_TOKEN>',
                },
              }
            : {
                httpUrl: endpointUrl,
              };
        return JSON.stringify({ mcpServers: { [key]: serverConfig } }, null, 2);
      },
      note: 'Consumer Gemini web/mobile apps do not yet provide a custom remote connector box; Gemini CLI supports remote servers today.',
    },
  ];
}

export const AI_CLIENT_GUIDES: readonly AiClientGuide[] = getAiClientGuides('bearer');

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

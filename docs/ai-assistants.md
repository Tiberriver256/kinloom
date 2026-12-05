# AI assistants (Remote MCP and browser WebMCP)

Kinloom (`Tiberriver256/kinloom`) includes two opt-in, off-by-default plugins that let family members and researchers explore historical archive records with AI assistants while keeping living relatives private:

- **Remote MCP (`kinloom-mcp-server`):** A stateless Model Context Protocol (`2026-07-28`, with 2025 stateless compatibility) endpoint at `POST /mcp` for Claude, ChatGPT, Grok, Meta Muse, Gemini CLI, Cursor, and VS Code.
- **Browser WebMCP (`kinloom-webmcp-ui`):** An in-tab `document.modelContext` tool bridge for WebMCP-capable browsers that shares the visitor's active archive tab without exposing credentials.

Both plugins stay disabled until a site administrator enables them. When disabled, `/mcp` returns HTTP `404`, the footer guide link stays hidden, and browser visitors incur zero WebMCP runtime overhead.

## Visitor setup at `/ai-assistants`

Once a site administrator enables Remote MCP in **Site Administration** > **Plugins & Publishing**, Kinloom adds a quiet **Use with an AI assistant** link to the archive footer that opens `/ai-assistants`.

The `/ai-assistants` page provides:

- The archive's canonical `/mcp` endpoint URL with one-click copy.
- Guided setup tabs for **Claude**, **ChatGPT**, **Grok**, **Meta Muse**, and **Gemini CLI** (including copyable chat setup prompts and JSON client snippets).
- Automatic adaptation to `capabilities.mcpAuthMode` (`'oauth'`, `'bearer'`, or `'public_anonymous'`), so visitors only see sign-in or token steps that match how the archive is configured.

## Enable Remote MCP in Site Administration

1. Sign in as an archive `admin` and open `/admin` > **Plugins & Publishing**.
2. Locate **AI Assistants (Remote MCP)** (`kinloom-mcp-server`).
3. Turn on **Enable AI Assistant Connection (`/mcp`)** (`enabled: true`).
4. Review authentication and rate-limit settings, then select **Save AI Assistants (Remote MCP) Settings**.

### Declarative plugin settings reference

| Setting key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `false` | Enables `POST /mcp`, OAuth discovery routes, and the `/ai-assistants` footer link. |
| `builtin_oauth_enabled` | `boolean` | `true` | Enables Kinloom's built-in stateless OAuth 2.1 + PKCE (`S256`) sign-in flow. |
| `allow_anonymous_public_reads` | `boolean` | `false` | Allows unauthenticated read-only `/mcp` calls on `public` archives when OAuth is turned off. Ignored on `private` archives. |
| `allowed_origins` | `string` | `""` | Optional comma-separated HTTPS origins allowed to send browser `Origin` headers to `/mcp`. Leave empty for same-origin and desktop/cloud AI clients. |
| `max_requests_per_minute` | `number` | `60` | Per-token sliding-window rate limit (`10` to `600` requests per minute). |
| `oauth_enabled` | `boolean` | `false` | Switches `/.well-known/oauth-protected-resource` to point to an external OAuth 2.1 Authorization Server. |
| `oauth_issuer_url` | `url` | `""` | HTTPS issuer URL for an external OAuth 2.1 / CIMD-capable Authorization Server (such as Cloudflare Access or Authentik). |
| `oauth_audience` | `string` | `""` | Optional canonical `aud` / `resource` URI override (defaults to `https://<origin>/mcp`). |

## Built-in stateless OAuth 2.1 (`builtin_oauth_enabled`)

Built-in OAuth 2.1 defaults to `true` so enrolled family members can connect Claude, ChatGPT, Grok, or Meta Muse with their regular Kinloom sign-in instead of copying bearer tokens. It runs entirely statelessly on Cloudflare Workers isolates using HMAC-SHA256 keys derived from `SESSION_SECRET`—requiring zero extra D1 tables or Durable Objects:

- **Discovery endpoints:** `GET /.well-known/oauth-protected-resource` (`RFC 9728`) and `GET /.well-known/oauth-authorization-server` (`RFC 8414`).
- **Client registration:** Supports Client ID Metadata Documents (CIMD) and stateless Dynamic Client Registration (`POST /oauth/register`, issuing signed `klm_client_` IDs).
- **Authorization and consent:** `GET /oauth/authorize` and `POST /oauth/authorize` verify PKCE (`S256`), require an active Kinloom user session, render a consent screen showing the requesting AI client and read-only scope, and issue short-lived signed `klm_code_` authorization codes (120-second TTL).
- **Token exchange:** `POST /oauth/token` validates the PKCE `code_verifier` and `redirect_uri` and returns a signed `klm_oauth_` bearer token (30-day TTL) scoped strictly to `archive:read`.

To delegate authorization to an external identity provider instead, enable `oauth_enabled` and enter your provider's HTTPS `oauth_issuer_url`.

## Scoped `klm_` bearer tokens

Desktop tools, CLI agents (such as Gemini CLI), and archives with OAuth disabled can authenticate to `POST /mcp` using standard Kinloom scoped Agent Tokens (`Authorization: Bearer klm_...`):

1. Open `/admin` > **Agent Tokens** and create a token with the `read_backup` scope (or `write_batch`, which also grants read-only MCP access).
2. Configure your AI client with `Authorization: Bearer klm_...` targeting `https://ARCHIVE_DOMAIN/mcp`.

Hard security boundaries enforced on `/mcp`:

- Browser session cookies are rejected with HTTP `401` on `/mcp` so ambient browser tabs cannot silently call MCP endpoints.
- `archive:admin` is permanently excluded from the MCP scope model. Administrative operations (users, invites, tokens, plugin secrets, and self-updates) are unreachable through MCP.
- Unexpected browser `Origin` headers are rejected with HTTP `403` to block DNS rebinding attacks.

## `allow_anonymous_public_reads` precedence

Kinloom computes `capabilities.mcpAuthMode` from archive visibility (`ARCHIVE_MODE`) and plugin settings in this order:

1. **Public archive with `allow_anonymous_public_reads: true` and `builtin_oauth_enabled: false`:** Resolves to `public_anonymous`. Visitors and AI clients can query redacted deceased records on `/mcp` without signing in or supplying a bearer token.
2. **Built-in OAuth enabled (`builtin_oauth_enabled: true`, the default) OR external OAuth configured (`oauth_enabled: true` with `oauth_issuer_url`):** Resolves to `oauth`. On `public` archives, keeping `builtin_oauth_enabled: true` takes precedence over `allow_anonymous_public_reads` for the advertised auth mode. Turn off `builtin_oauth_enabled` if you want a public archive to advertise anonymous read-only access.
3. **All other configurations (including `private` archives with OAuth disabled):** Resolves to `bearer`. Private archives ignore `allow_anonymous_public_reads` and always require OAuth 2.1 or a valid `klm_` bearer token.

## Living-person privacy guarantees

Both Remote MCP and Browser WebMCP enforce Kinloom's living-person privacy fence at the boundary:

- **Pre-redacted reads:** Remote MCP reads through `BundleReadService` and filters out every record where `is_living` is `true` or `full_name` is `'Living'`. Raw unredacted D1 rows are never serialized into MCP responses.
- **Read-only scope:** Remote MCP ships 11 read-only archival tools (`archive_overview`, `get_event`, `get_evidence_gaps`, `get_kinship_path`, `get_narrative`, `get_person`, `list_recent_revisions`, `search_events`, `search_people`, `search_places`, `search_sources`), 2 core `kinloom://` resources (`kinloom://archive/overview`, `kinloom://revisions/recent`), and 4 research prompts (`draft_biography_from_sources`, `prepare_research_batch`, `resolve_fact_conflict`, `verify_person_citations`).
- **Untrusted-content framing and payload caps:** Free-text narratives and archival excerpts carry `untrusted_archival_data` framing to defend against indirect prompt injection. Remote MCP caps responses at 64 KB with cursor pagination (`limit <= 50`).
- **Strict deceased-only WebMCP wall:** Browser WebMCP filters all person lookups and kinship paths through `isDeceasedPublicPersonForWebMcp()`, refusing living records even when an administrator is signed in so living-person PII is never copied into a third-party browser agent's context window.

## Browser WebMCP (`kinloom-webmcp-ui`)

`createWebMcpPlugin({ enabled: true })` in `@kinloom/ui` registers read-only and collaborative navigation tools with `document.modelContext.registerTool()` inside HTTPS Secure Contexts (or `localhost`):

- **Zero overhead when unsupported or off:** When `enabled` is `false` (default) or `document.modelContext` is absent, the plugin renders nothing and loads zero runtime code.
- **11 core tools (5 global + 6 route-scoped):**
  - **Global (active whenever the archive bundle is loaded):** `kinloom_get_archive_overview`, `kinloom_search_people`, `kinloom_get_person`, `kinloom_search_places`, and `kinloom_navigate`.
  - **Route-scoped (registered and aborted automatically on navigation):** `kinloom_get_current_person_sources` (`/person/:slug`), `kinloom_get_current_place_people` (`/place/:slug`), `kinloom_focus_tree_person` (`/tree`), `kinloom_filter_timeline_year` (`/time`), `kinloom_compute_kinship` (`/kinship`), and `kinloom_open_source_reader` (`/evidence`).
- **Human-in-the-loop controls and limits:** When active in a supported browser, a subtle footer status pill displays the active tool count and provides a one-click **Pause Agent Tools** switch that immediately aborts registrations. Tools enforce an 8 KB prose truncation cap, a 30-calls-per-10-seconds rate limit, and automatic `AbortController` teardown on route change or session revocation.
- **Private-archive gating:** On private archives, zero WebMCP tools register until the visitor passes the authentication gate.

## Related topics

- [Configure a Kinloom archive](admin/configuration.md)
- [Managing archive access and privacy](admin/access-and-privacy.md)
- [Declarative plugin settings schema](plugin-settings.md)
- [Kinloom plugin API reference](developers/plugin-api-reference.md)

## Troubleshooting

### `POST /mcp` returns `404 Not Found`

Confirm **Enable AI Assistant Connection (`/mcp`)** is turned on in `/admin` > **Plugins & Publishing** > **AI Assistants (Remote MCP)** and saved.

### `POST /mcp` returns `401 Unauthorized` from a browser or curl request

Browser session cookies are rejected on `/mcp`. Authenticate with a built-in OAuth 2.1 access token (`klm_oauth_...`) or an Agent Token (`Authorization: Bearer klm_...`) minted in `/admin` > **Agent Tokens**.

### `POST /mcp` returns `403 Forbidden`

The request included a cross-origin `Origin` header not listed in **Allowed Browser Origins** (`allowed_origins`). Add the exact HTTPS origin in `/admin` > **Plugins & Publishing** if you are connecting from a browser-hosted MCP client.

### Public archive still prompts for OAuth sign-in on `/ai-assistants`

Built-in OAuth (`builtin_oauth_enabled: true`) takes precedence over `allow_anonymous_public_reads`. Turn off **Enable Built-In OAuth 2.1 Sign-In** while leaving **Allow Anonymous Read-Only Access on Public Archives** enabled to advertise `public_anonymous` mode.

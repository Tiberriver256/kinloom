# Built-in podcast feeds and Podcasting 2.0 reference

Kinloom exposes built-in, privacy-safe podcast feeds on both server-hosted archives (`/api/podcast/*` backed by `packages/server/src/http/routes/podcastRoutes.ts` and `packages/server/src/services/podcastService.ts`) and static builds (`dist/podcast.xml` emitted by `packages/cli/src/commands/prerenderStatic.ts`). Narrated **Biographies**, **Family Stories**, **Memoirs**, and **Documentary** stories compile into an RSS 2.0, iTunes, and Podcast Index feed with Podcasting 2.0 JSON Chapters, synced WebVTT or plain-text transcripts, per-episode artwork, and fail-closed living-person redaction.

For end-user browsing and subscription steps on `/podcast` or in Apple Podcasts, Pocket Casts, or Overcast, read [Follow spoken stories in a podcast app](https://tiberriver256.github.io/kinloom/optional-features/podcast-subscription) (source: [`apps/docs/content/docs/optional-features/podcast-subscription.mdx`](../apps/docs/content/docs/optional-features/podcast-subscription.mdx)).

## `/podcast` showcase page, Open Graph cards, and JSON-LD

Every Kinloom archive registers the `/podcast` route (`PodcastPage` in `packages/ui/src/pages/PodcastPage.tsx`, mounted in `packages/ui/src/KinloomApp.tsx`) as a browsable **Family Podcast** directory:

- **Episode browsing and playback:** Lists all eligible deceased-only episodes extracted via `extractPodcastEpisodes`, with category filters (**All**, **Biographies**, **Family Stories**, **Memoirs**, **Documentaries**) and in-page playback integrated with `NarrativeAudioContext`.
- **Token-free sharing:** Each episode card includes a **Share** button that opens `ShareInviteModal` with a token-free `?audio=...&t=...` target path (`buildNarrativeAudioTargetPath` in `packages/ui/src/components/shareHelpers.ts`) and `buildPlainUrl` (`packages/ui/src/components/share/useShareInviteState.ts`). `SubscribePodcastModal` also routes **Share Podcast Page** through `ShareInviteModal` and `buildPlainUrl`, copying or sharing the clean `/podcast` URL without personal `?token=` credentials. The `/podcast` header uses the top-bar **Share** button.
- **Open Graph preview cards:** `handleDynamicOgRequest` (`packages/server/src/http/routes/ogRoutes.ts`) serves `/og/podcast.png` (canonical `1200×630` PNG social card) for `/podcast`, and `renderPodcastOgCardSvg` (`packages/server/src/http/routes/og/ogEntityCards.ts`) renders episode-specific `/og/podcast.png?audio=<slug>&t=<seconds>` cards with timestamp metadata and fail-closed living-person artwork checks. Legacy `/og/podcast.svg` requests never serve SVG; `buildLegacySvgOgResponse` (`packages/server/src/http/routes/og/ogRasterizeResponse.ts`) returns a `301` redirect to `/og/podcast.png` in `public` mode and `404` in `private` mode.
- **Schema.org `PodcastSeries` JSON-LD:** `buildPodcastSeriesJsonLd` (`packages/core/src/seo.ts`) emits a `PodcastSeries` JSON-LD block containing `PodcastEpisode` items (`name`, `description`, `url`, `datePublished`, `timeRequired`) and a public `webFeed` URL (rejecting any URL containing `?token=`) when eligible episodes exist.
- **HTML RSS autodiscovery:** `renderRouteOgHeadTags` (`packages/server/src/http/ogHeadRewrite.ts`) injects `<link rel="alternate" type="application/rss+xml" title="..." href="..." />` into non-redacted public HTML pages, pointing to `/api/podcast/feed.xml` on server-hosted public archives or canonical `podcast.xml` on static builds. Private or redacted pages omit the autodiscovery tag.

## Static archive podcast outputs (`kinloom prerender-static`)

When at least one eligible deceased-only episode exists, `packages/cli/src/commands/prerenderStatic.ts` always emits `dist/podcast/index.html` (with `PodcastSeries` JSON-LD) and `dist/og/podcast.png` (`1200×630` PNG social card), even without `site.canonicalUrl` / `canonicalOrigin`. When `site.canonicalUrl` is configured with a valid `http(s)` origin, `prerenderStatic.ts` also includes `/podcast` in `dist/sitemap.xml` (matching server `sitemap.xml` via `includePodcastRoute`) and generates canonical static podcast feed artifacts (`podcastFeedWritten: true` in `--json` output):

| Output path | Content type / format | Description |
| --- | --- | --- |
| `dist/podcast/index.html` | `text/html` | Pre-rendered `/podcast` SPA shell with `PodcastSeries` JSON-LD (emitted whenever eligible episodes exist, even without `canonicalOrigin`). |
| `dist/og/podcast.png` | `image/png` (`1200×630`) | Static Open Graph preview card for `/podcast` (emitted whenever eligible episodes exist, even without `canonicalOrigin`). |
| `dist/podcast.xml` | `application/rss+xml` | Canonical RSS 2.0 + iTunes + Podcast Index feed pointing enclosures and episode artwork to canonical `media/...` URLs (requires `canonicalOrigin`). |
| `dist/podcast/artwork.png` | `image/png` (`1400×1400`) | Rasterized square show cover generated from archive branding (requires `canonicalOrigin`). |
| `dist/podcast/chapters/<episodeId>.json` | `application/json+chapters` | Podcasting 2.0 JSON Chapters v1.2.0 sidecar files for eligible documentary episodes (requires `canonicalOrigin`). |
| `dist/podcast/transcripts/<episodeId>.(vtt\|txt)` | `text/vtt` or `text/plain` | Synced WebVTT captions (`.vtt`) for documentaries or plain-text transcripts (`.txt`) for narratives (requires `canonicalOrigin`). |

In the UI, `resolvePodcastFeedSupport` (`packages/ui/src/lib/feedSupport.ts`) resolves the static `podcast.xml` URL, while `derivePodcastModalAccess` (`packages/ui/src/components/SubscribePodcastModal.tsx`) suppresses static feed URLs on private builds and hides **Episode Categories** on static feeds.

## HTTP endpoints under `/api/podcast/*`

All eight podcast routes attach `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer` so private feed URLs and capability tokens are never indexed by search crawlers or leaked via HTTP referrers.

| Method | Path | Auth mode | Response type & caching | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/podcast/token` | Signed-in `user` (`viewer`+) | `application/json`; `Cache-Control: no-store` | Returns `{ token, feed_url, podcast_url, archive_mode }` with an encrypted personal subscription token. |
| `POST` | `/api/podcast/token/rotate` | Signed-in `user` (`viewer`+) + CSRF `Origin` | `application/json`; `Cache-Control: no-store` | Increments `users.podcast_token_nonce` and returns a new token, revoking prior links immediately. |
| `GET`, `HEAD` | `/api/podcast/feed.xml` | Public in `public` mode; signed-in user or `?token=` in `private` mode | `application/rss+xml; charset=utf-8`; `ETag` (`304`), `X-Kinloom-Revision`, `Vary: Cookie, Authorization` | Serves the RSS 2.0 + iTunes + Podcast Index feed; supports `?kinds=biography,family_story,memoir,documentary`. |
| `GET`, `HEAD` | `/api/podcast/artwork.png` | Same as `feed.xml` | `image/png` (`200`) or `302` to `/icon-512.png`; `private, no-store` or `public, max-age=86400` | Serves the `1400×1400` square show cover PNG rasterized from archive branding, falling back to `/icon-512.png`. |
| `GET`, `HEAD` | `/api/podcast/audio/*` | Same as `feed.xml` | Audio MIME; `200` or `206`, `Accept-Ranges: bytes`, `Content-Range`, `ETag` | Streams allowlisted audio enclosures from R2 with HTTP byte-range support. |
| `GET`, `HEAD` | `/api/podcast/image/*` | Same as `feed.xml` | `image/jpeg`, `image/png`, `image/webp`, or `image/gif`; `200` or `206`, `Accept-Ranges: bytes`, `ETag` | Streams allowlisted per-episode and chapter artwork from R2 after living-person checks. |
| `GET`, `HEAD` | `/api/podcast/chapters/:episodeId.json` | Same as `feed.xml` | `application/json+chapters; charset=utf-8`; `private, no-store` or `public, max-age=300`, `Vary: Cookie, Authorization` | Serves Podcasting 2.0 JSON Chapters v1.2.0 for eligible `documentary` episodes. |
| `GET`, `HEAD` | `/api/podcast/transcript/:episodeId.(vtt\|txt)` | Same as `feed.xml` | `text/vtt; charset=utf-8` or `text/plain; charset=utf-8`; `private, no-store` or `public, max-age=300`, `Vary: Cookie, Authorization` | Serves synced WebVTT cues (`.vtt`, documentaries) or plain-text transcripts (`.txt`, narratives). |

### Authentication, token rotation, and caching headers

- **Encrypted personal tokens:** `GET /api/podcast/token` issues a domain-bound, purpose-bound (`podcast_feed`) WebCrypto AES-256-GCM token (`v1.<base64url>` in `packages/server/src/services/podcastToken.ts`) derived from `SESSION_SECRET`. Zero plaintext email addresses appear in `?token=` URLs, browser history, or podcast client logs.
- **Role boundary:** Only lasting signed-in `user` accounts (`viewer`, `editor`, or `admin`) can mint or rotate personal tokens. Temporary `invite_viewer` guest links receive HTTP `403 FORBIDDEN` on `/api/podcast/token` and `/api/podcast/token/rotate`, while unauthenticated private-mode reads receive HTTP `401 UNAUTHORIZED`.
- **Immediate revocation:** `POST /api/podcast/token/rotate` enforces CSRF `Origin` validation, increments `users.podcast_token_nonce` (added in D1 migration `packages/worker/migrations/0016_user_podcast_token_nonce.sql`), and invalidates all previous links on the next request (`REVOKED_PODCAST_TOKEN`). Deleting a member account in `/admin` also revokes their token. During `SESSION_SECRET` rotation, set `SESSION_SECRET_PREVIOUS` so existing subscriptions stay valid during the transition window.
- **ETag revalidation and caching:** `/api/podcast/feed.xml` emits a weak revision-aware `ETag` (`W/"pod2-r<rev>-<mode>-<kinds>-<year>-<tokenTag>"`) and responds with `304 Not Modified` when `If-None-Match` matches. Private or authenticated requests return `Cache-Control: private, no-cache` on `feed.xml` and `private, no-store` on artwork, audio, image, chapters, and transcript endpoints; anonymous public requests use `public, max-age=300, must-revalidate` (`feed.xml`), `public, max-age=300` (chapters and transcripts), `public, max-age=3600` (audio and episode images), and `public, max-age=86400` (`artwork.png`).
- **Byte-range streaming:** Both `/api/podcast/audio/*` and `/api/podcast/image/*` delegate to `MediaService.getMedia`, returning `206 Partial Content` with `Accept-Ranges: bytes` and `Content-Range` so podcast players can seek without re-downloading full files.

## RSS 2.0, iTunes, and Podcasting 2.0 XML contract

`serializePodcastFeedXml` (`packages/core/src/podcast/serializeRss.ts`) declares the `itunes`, `podcast` (`https://podcastindex.org/namespace/1.0`), and `atom` namespaces and serializes channel and item metadata per request so caller tokens and origins are never shared across cached snapshots.

### Channel-level tags

- `<podcast:locked>yes</podcast:locked>` and `<itunes:block>yes</itunes:block>` are always emitted to discourage public podcast directories from scraping or indexing family archives.
- `<atom:link rel="self" type="application/rss+xml" />` carries the canonical self URL (including `?token=` and `?kinds=` when present).
- `<itunes:image href="...">` and RSS `<image>` point to `/api/podcast/artwork.png` (carrying `?token=` when authenticated).
- `<itunes:explicit>false</itunes:explicit>` and `<itunes:category text="History" />` (configurable) populate standard podcast client metadata.

### Episode-level tags and R2 enclosure hydration

Each eligible `<item>` emits `<title>`, `<description>`, `<link>`, `<guid isPermaLink="false">`, `<pubDate>`, `<enclosure url="..." length="..." type="..." />`, and optional `<itunes:duration>` (`HH:MM:SS` or `MM:SS`), `<itunes:author>`, `<itunes:image>`, `<podcast:chapters>`, and `<podcast:transcript>`:

```xml
<item>
  <title>Sidney Jones and the Harbor Mill</title>
  <description>Narrated documentary tracing Sidney Jones at the 1898 harbor mill.</description>
  <link>https://archive.example.org/stories/sidney-jones-harbor-mill</link>
  <guid isPermaLink="false">kinloom:podcast:story:story_harbor:stories/harbor-mill/narration.mp3</guid>
  <pubDate>Tue, 14 Apr 2026 12:00:00 GMT</pubDate>
  <enclosure url="https://archive.example.org/api/podcast/audio/stories/harbor-mill/narration.mp3" length="4829184" type="audio/mpeg" />
  <itunes:duration>5:02</itunes:duration>
  <itunes:author>Sidney Jones</itunes:author>
  <itunes:image href="https://archive.example.org/api/podcast/image/stories/harbor-mill/mill-1898.jpg" />
  <podcast:chapters url="https://archive.example.org/api/podcast/chapters/story_harbor.json" type="application/json+chapters" />
  <podcast:transcript url="https://archive.example.org/api/podcast/transcript/story_harbor.vtt" type="text/vtt" />
</item>
```

Before caching an archive revision, `PodcastService` (`packages/server/src/services/podcastService.ts`) hydrates any episode whose `sizeBytes` is `0` (including all `documentary` stories) by calling `MediaService.headMedia` against R2 with a concurrency limit of `8`. Episodes whose R2 object is missing (`404`) or still has `0` bytes are omitted from the feed, chapters map, transcripts map, and media allowlists so podcast apps never receive invalid zero-length `<enclosure>` tags.

## Chapters, transcripts, and living-person privacy guarantees

Kinloom derives chapters and transcripts from raw archive data inside `packages/core/src/podcast/chaptersAndTranscripts.ts` and enforces living-person privacy fail-closed in **both** `public` and `private` archive modes.

### Podcasting 2.0 JSON Chapters v1.2.0

For every eligible `documentary` story with one or more beats, `buildDocumentaryChapterRecords` sorts beats by `startMs`, converts `startMs` to seconds (`startTime`), scrubs living relatives' names from each beat title (falling back to `Chapter N` if blank), and records a token-independent `imgMediaKey` when the beat references a local media asset. Per request, `serializePodcastChaptersJson` emits a Podcasting 2.0 JSON Chapters v1.2.0 document (`application/json+chapters`) injecting the caller's `siteOrigin` and `?token=` into each chapter `img` URL:

```json
{
  "version": "1.2.0",
  "chapters": [
    {
      "startTime": 0,
      "title": "Opening at Alder Creek",
      "img": "https://archive.example.org/api/podcast/image/stories/harbor-mill/mill-1898.jpg"
    }
  ]
}
```

### Synced WebVTT and plain-text transcripts

- **Documentaries (`text/vtt`):** `buildDocumentaryWebVtt` builds a WebVTT (`WEBVTT`) file from each beat's `startMs`, `durationMs`, and `narration`, formatting timestamps as `HH:MM:SS.mmm`, replacing `-->` in cue text with `->`, and scrubbing living relatives' names.
- **Narratives (`text/plain`):** `buildNarrativePlainTextTranscript` strips Markdown and inline media-strip directives from `narrative.body_md` for eligible `biography`, `family_story`, and `memoir` episodes and scrubs living relatives' names. (`research_note` narratives are excluded from podcast feeds.)

### Fail-closed living-person exclusion, text scrubbing, and artwork filtering

- **Deceased-only episodes:** `resolveEligiblePodcastSources` classifies people with `resolveEffectiveLiving` and excludes every narrative whose `subject_person_id` or `person_ids` links to a living relative, and every documentary whose `personId`, `slug`, `id`, or `personName` matches a living relative, in both `public` and `private` modes.
- **Automatic text scrubbing:** `scrubLivingNames` redacts living relatives' full and alternate names across episode titles, descriptions, documentary author fields, chapter titles, WebVTT cues, and plain-text transcripts.
- **Artwork privacy fence:** `PodcastService` checks every candidate episode and chapter `artworkMediaKey` / `imgMediaKey` with `isMediaBlobLinkedToLiving` before building `eligibleArtworkKeys`. Any image linked to a living person (such as a group photo referenced by a documentary beat) is stripped from `<itunes:image>`, removed from chapter `img` fields, and rejected with HTTP `404` on `/api/podcast/image/*`. `/api/podcast/image/*` also restricts responses to `image/jpeg`, `image/png`, `image/webp`, and `image/gif`.
- **Spoken audio boundary:** Living-name scrubbing applies only to generated text fields, chapters, and transcripts; **spoken audio files are not automatically redubbed or scrubbed**. If a deceased person's recording speaks a living relative's name that was typed into the story, an editor or administrator must edit the text and re-record the audio.

## `@kinloom/core` podcast exports

The root `@kinloom/core` barrel (`packages/core/src/index.ts`) re-exports three pure, runtime-agnostic podcast modules:

| Module | Primary exports | Description |
| --- | --- | --- |
| `podcast/extractEpisodes.ts` | `PODCAST_EPISODE_KINDS`, `extractPodcastEpisodes`, `resolveEligiblePodcastSources`, `readPodcastAudioMeta`, `resolvePodcastEpisodeKind`, `normalizePodcastMediaKey`, `resolveAudioMimeTypeFromPath`, `stripMarkdownToPlainText` | Fail-closed deceased-only episode extraction, media key normalization, and Markdown stripping. |
| `podcast/chaptersAndTranscripts.ts` | `PODCAST_CHAPTERS_SPEC_VERSION`, `extractPodcastChaptersAndTranscripts`, `buildDocumentaryChapterRecords`, `serializePodcastChaptersJson`, `buildDocumentaryWebVtt`, `buildNarrativePlainTextTranscript`, `formatWebVttTimestamp` | Podcasting 2.0 JSON Chapters v1.2.0, documentary WebVTT, and narrative plain-text transcript builders with `scrubLivingNames`. |
| `podcast/serializeRss.ts` | `serializePodcastFeedXml`, `formatItunesDuration`, `buildPodcastEnclosureUrl`, `buildPodcastArtworkUrl`, `buildPodcastEpisodeArtworkUrl`, `buildPodcastChaptersUrl`, `buildPodcastTranscriptUrl` | RSS 2.0 + iTunes + Podcast Index XML serializer and tokenized `/api/podcast/*` URL builders. |

## Related topics

- [Follow spoken stories in a podcast app (End-User Guide)](../apps/docs/content/docs/optional-features/podcast-subscription.mdx)
- [Managing archive access and privacy](admin/access-and-privacy.md)
- [Protecting living relatives in your family archive](guide/protecting-living-relatives.md)
- [Core SDK reference (`@kinloom/core`)](developers/core-sdk-reference.md)
- [Specialty Stories authoring guide](developers/specialty-stories.md)

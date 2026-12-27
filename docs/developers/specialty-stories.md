# Specialty Stories authoring guide

**Diataxis mode:** How-to and reference.

This guide is for AI agents and developers authoring, validating, building, and publishing interactive, citation-grounded Specialty Stories for deceased people in `Tiberriver256/kinloom`—an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. If you are building a custom server, UI, or CLI plugin instead, start with the [Kinloom plugin authoring guide](plugin-authoring.md).

> **Warning:** Specialty Stories apply strictly to deceased people (`is_living: false`). Never author a Specialty Story for a living person, and never include living relatives' full names, exact birth dates, addresses, or photographs in narration, captions, or `assets/`. The `StoriesPersonSlot` component automatically hides the **Specialty Stories** shelf on living Person Profiles.

## Supported Specialty Story formats

Choose one of the three typed formats in `SpecialtyStorySchema` (`packages/core/src/schemas/stories.ts`) based on how the historical evidence is structured:

| Format | Interaction controls | Description |
| --- | --- | --- |
| `documentary` | Play/pause, beat scrubber, keyboard shortcuts (`Space`, `Left`/`Right`, `C` for captions), optional audio sync | Timed visual narrative (`16:9` widescreen or `9:16` portrait) with live captions and optional narration audio plus word timestamps. |
| `scroll` | Scroll-synced or focus-activated narrative cards with pull quotes and sticky visual stage | Long-form archival essay paired with a synchronized artifact, scan, or portrait panel. |
| `map` | Interactive SVG route map, dated location pins, and chronological stepper (`Left`/`Right`) | Chronological place-to-place migration and life journey with WGS-84 coordinates. |

## Ground every beat with Genealogical Proof Standard citations

Every beat in a Specialty Story must cite at least one entry in top-level `citations[]`. Follow Kinloom's [ubiquitous language](../ubiquitous-language.md) and the Genealogical Proof Standard (GPS) three-layer evidence taxonomy when labeling sources in story prose and citations:

- **Source classification:** Classify each cataloged record as an **Original**, **Derivative**, or **Authored** Source (never label a Source itself as a `primary source` or `secondary source`).
- **Information proximity:** Distinguish **Primary** Information (firsthand informant), **Secondary** Information (hearsay or later recollection), and **Indeterminate** Information within each Source.
- **Evidence relevance:** Explain whether the Information provides **Direct**, **Indirect**, or **Negative** Evidence for the beat's historical claim.

## Author, validate, build, and publish a Specialty Story

### Step 1: Scaffold a story workspace

Run `kinloom stories init` to generate a typed story workspace (`story.json` with `schemaVersion: 1`, `style.json` mapped to `@kinloom/tokens`, and an `assets/` directory):

```bash
kinloom stories init \
    --person PERSON_ID \
    --format documentary \
    --title "STORY_TITLE" \
    --out ./stories/STORY_SLUG
```

Replace the following:

- `PERSON_ID`: Deceased person identifier from `data/people.yaml` (for example, `p_sidney_jones`).
- `STORY_TITLE`: Display title for the Specialty Story (for example, `Sidney Jones and the Harbor Mill`).
- `STORY_SLUG`: Lowercase kebab-case folder name matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`.

Optional flags for `kinloom stories init` are listed below:

| Flag | Values | Description |
| --- | --- | --- |
| `--site` | Archive base URL | Hydrates `personName`, `birthYear`, and `deathYear` from `GET /api/bundle`. |
| `--token` | Agent token or `KINLOOM_TOKEN` | Authenticates `--site` hydration requests against a private archive. |
| `--aspect-ratio` | `16:9` or `9:16` | Sets widescreen or portrait staging for `documentary` stories. |
| `--force` | Boolean flag | Overwrites an existing `story.json` and `style.json` in the target directory. |

### Step 2: Author beats and satisfy format invariants

Every beat in `story.json` must provide a unique `id`, non-empty prose (`narration` for `documentary`, `body` for `scroll`, or `narrative` for `map`), a concise non-empty `caption` for screen readers and live captions, and `citationIds` matching entries in `citations[]`.

Each format also enforces structural invariants checked by `validateStoryBundle`:

- **`documentary`:** `startMs` must be strictly monotonic and non-overlapping (`beats[i].startMs >= beats[i - 1].startMs + beats[i - 1].durationMs`). Optional `wordTimestamps` must also satisfy `startMs <= endMs` without overlaps.
- **`scroll`:** Each beat must declare a unique `key` for scroll-step anchoring.
- **`map`:** Stops must appear in chronological order (`beats[i].year >= beats[i - 1].year`) with valid WGS-84 coordinates (`lat` in `[-90, 90]`, `lng` in `[-180, 180]`).

### Step 3: Validate the story bundle deterministically

Run `kinloom stories validate` before building or publishing. Pass `--json` in automated agent loops to receive structured `StoryValidationDiagnostic` records:

```bash
kinloom stories validate ./stories/STORY_SLUG --json
```

The output is similar to the following:

```json
{
  "valid": true,
  "diagnostics": []
}
```

You can also validate and compile bundles programmatically from `@kinloom/core` using `validateStoryBundle`, `buildStorySummary`, and `compileStoryHtml`:

```ts kinloom-check
import {
  buildStorySummary,
  compileStoryHtml,
  type SpecialtyStory,
  validateStoryBundle,
} from '@kinloom/core';

export function validateAndCompileStory(
  rawStory: SpecialtyStory,
  existingAssets: ReadonlySet<string>
): { readonly html: string; readonly beatCount: number } {
  const result = validateStoryBundle(rawStory, { existingAssets });
  if (!result.valid || !result.story) {
    const first = result.diagnostics[0];
    throw new Error(
      first ? `${first.code}: ${first.message}` : 'Story validation failed.'
    );
  }
  const summary = buildStorySummary(result.story);
  return {
    html: compileStoryHtml(result.story),
    beatCount: summary.beatCount,
  };
}
```

### Step 4: Build portable offline artifacts

Compile a validated story workspace into `<slug>.story.json` (normalized bundle), `<slug>.html` (self-contained offline HTML preview with light/dark mode and embedded JSON), and copied `assets/`:

```bash
kinloom stories build ./stories/STORY_SLUG \
    --out ./dist/stories
```

### Step 5: Publish and list stories

Verify publication first with `--dry-run`:

```bash
kinloom stories publish ./stories/STORY_SLUG --dry-run
```

Publish to a local static archive manifest (default `public/stories/stories-manifest.json`):

```bash
kinloom stories publish ./stories/STORY_SLUG \
    --out ./public/stories
```

Publish to a remote Kinloom archive server using a synthetic or configured origin and `KINLOOM_TOKEN`:

```bash
kinloom stories publish ./stories/STORY_SLUG \
    --site https://archive.example.test \
    --token "$KINLOOM_TOKEN"
```

List published stories filtered by deceased person ID:

```bash
kinloom stories list --person PERSON_ID
```

### SEO, Open Graph cards, and invite preview parity

Published Specialty Stories receive the same fail-closed living-person privacy guarantees across search indexing, structured data, social preview cards, and private invite previews:

- **Live `/sitemap.xml` story indexing:** In `public` mode, `createPublicSeoRouteHandler` (`packages/server/src/http/routes/seoRoutes.ts`) loads `/stories/stories-manifest.json` and each `<slug>.story.json` asset, validates every slug against `/^[a-z0-9]+(?:-[a-z0-9]+)*$/i`, and includes `/stories` plus public `/stories/<slug>` routes in `/sitemap.xml` (cached by revision and manifest hash). Stories linked to a living person, referencing a soft-deleted person or narrative, or containing a living person's name in the title or slug are excluded fail-closed; in `private` mode, `/sitemap.xml` returns `404`.
- **Schema.org `Article` JSON-LD:** Both live Worker responses and `kinloom prerender-static` emit XSS-safe `Article` JSON-LD via `buildArticleJsonLd()` (`packages/core/src/seo.ts`), setting `headline`, `url`, optional `description`, `image`, `datePublished`, deceased `author`, and deceased `about` (`subjectPerson`). Living-person names are scrubbed defensively, living authors or subjects are omitted, and redacted stories return `null` and fall back to generic `WebSite` JSON-LD.
- **Story Open Graph cover vignettes:** `kinloom prerender-static` writes `dist/og/story/<slug>.png` (`1200x630`, under 300 KB) by selecting the first non-living-linked raster beat media asset as an `attention`-cropped cover vignette. When no beat cover asset is available, it falls back to the deceased subject's portrait (`north` crop), and if the rasterized PNG exceeds the byte budget it falls back to a vignette-free SVG card.
- **Private invite preview fallback:** When an unauthenticated visitor opens `/invite/:token?next=/stories/<slug>` (or `/story/<slug>`) and no matching active `narrative` record exists in storage, `resolveInvitePreviewDestination` (`packages/server/src/http/invitePreviewDestination.ts`) falls back to `resolveSafeStoryForOg`, loading `/stories/<slug>.story.json` with full soft-delete and living-person redaction checks before returning a `ResolvedInvitePreviewDestination` (`{ kind, title, description?, imagePath?, ogTarget? }`, or `null` when redacted or missing). `finalizeInvitePreviewDestination` (`packages/server/src/http/routes/authRoutes.ts`) then signs eligible `/og/` `imagePath` values with `?og=v1.<sig>` to produce the `InvitePreviewDestination` (`{ kind, title, description?, imageUrl? }`) returned by the invite preview endpoint.

## Integrate the Specialty Stories UI plugin

Register `createStoriesUiPlugin()` in the `plugins` array passed to `<KinloomApp />`:

```tsx kinloom-check
import type { KinloomSiteConfig } from '@kinloom/core';
import { createStoriesUiPlugin, KinloomApp } from '@kinloom/ui';
import type React from 'react';

export interface ArchiveStoriesAppProps {
  readonly siteConfig: KinloomSiteConfig;
}

export const ArchiveStoriesApp: React.FC<ArchiveStoriesAppProps> = ({
  siteConfig,
}) => {
  const storiesPlugin = createStoriesUiPlugin({
    basePath: '/stories',
  });
  return <KinloomApp siteConfig={siteConfig} plugins={[storiesPlugin]} />;
};
```

`createStoriesUiPlugin` registers three UI seams when enabled:

- **`personDetail` slot:** Renders a compact **Specialty Stories** shelf on deceased Person Profiles (hidden automatically when no stories exist or when `person.is_living` is `true`).
- **`/stories` route:** Filterable index of published stories (`All Formats`, `Documentary`, `Scroll Story`, `Journey Map`).
- **`/stories/:slug` route:** Accessible Story Player (`StoryPlayerPage`) supporting light and dark themes, `prefers-reduced-motion`, a **Print Story** button (`window.print()`), and automatic `StoryPrintBooklet` output across all three formats.

### Printable story booklets

`StoryPlayerPage` renders a **Print Story** button beside **Share** and **Edit Story** in the player top bar. It mounts `StoryPrintBooklet` lazily (via `flushSync`) when printing is triggered by the **Print Story** button, a `beforeprint` event, or a `matchMedia('print')` change, waits for any pending booklet images to finish loading before calling `window.print()`, and unmounts the booklet on `afterprint` (or when print media ends while no image wait is active). When the user prints, `@media print` rules and `print-hide` classes suppress interactive chrome (including the player top bar, **Share** and **Print Story** buttons, draft toasts, the draft editor form, playback controls, transcripts, map steppers, and `ScrollStoryPlayer` chapter **Focus** buttons) and reveal the full booklet for the active story (including any saved local draft preview):

- **`documentary`:** Renders every beat in sequence with its beat counter, optional date, place, and duration metadata, title, media image and caption, narration prose, and inline citation pills.
- **`scroll`:** Renders every chapter in sequence with its chapter counter, optional date and place metadata, title, media image and caption, body prose, optional `pullQuote` blockquote, and inline citation pills.
- **`map`:** Renders a chronological route map SVG (`polyline` route line and labeled stop pins) followed by every stop with its stop counter, date, place label, WGS-84 coordinates (`lat`, `lng`), title, media image and caption, narrative prose, and inline citation pills.

### Podcasting 2.0 chapters and WebVTT transcripts for documentaries

Published `documentary` stories that include a local `audio.asset` are indexed automatically as `documentary` episodes in `/api/podcast/feed.xml`:

- **Chapters (`application/json+chapters`):** `buildDocumentaryChapterRecords` and `serializePodcastChaptersJson` convert each beat's `startMs`, `title`, and optional `media.asset` into Podcasting 2.0 JSON Chapters v1.2.0 served at `/api/podcast/chapters/:episodeId.json`.
- **Synced transcripts (`text/vtt`):** `buildDocumentaryWebVtt` converts each beat's `startMs`, `durationMs`, and `narration` into timed WebVTT cues served at `/api/podcast/transcript/:episodeId.vtt`.
- **Privacy enforcement:** Stories linked to living people are excluded fail-closed, living relatives' names are scrubbed from chapter titles, descriptions, and WebVTT cues, and beat images linked to living people are stripped by `isMediaBlobLinkedToLiving`. Spoken narration audio is not automatically redubbed.

See [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md) for the full RSS XML, chapters JSON, and HTTP caching contract.

## Related topics

- [Kinloom plugin authoring guide](plugin-authoring.md)
- [Testing and publishing Kinloom plugins](testing-and-publishing-plugins.md)
- [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)
- [Kinloom architecture overview](architecture.md)

## Troubleshooting

- **"Referenced asset '...' was not found in the story workspace." (`MISSING_ASSET`):** A beat `media.asset` or `audio.asset` points to a file absent from `assets/`. Copy the file into `assets/` or update the relative path (for example, `assets/census-1880.jpg`).
- **"NON_MONOTONIC_TIMESTAMP" or "NON_MONOTONIC_WORD_TIMESTAMP":** A `documentary` beat starts before the previous beat ends, or a word timestamp overlaps the prior word. Set each beat's `startMs` to at least `previous.startMs + previous.durationMs`.
- **"UNCITED_BEAT" or "UNKNOWN_CITATION_REF":** A beat has an empty `citationIds` array or references an ID missing from top-level `citations[]`. Add an Original, Derivative, or Authored Source entry to `citations[]` and link its `id`.
- **"Unknown option '...'. Run `kinloom stories --help` for usage.":** An unrecognized CLI flag was passed. Run `kinloom stories --help` and check the supported flags for `init`, `validate`, `build`, `publish`, and `list`.
- **Story shelf does not appear on a Person Profile:** Either `person.is_living` is `true` (Specialty Stories are suppressed for living people) or `story.personId` does not match the person's `id` in `data/people.yaml`.

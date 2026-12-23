# Embed inline document strips in narratives

> **Canonical User Guide:** For reading biographies and inspecting zoomed scans in the web app, see [Read a Person Profile](https://tiberriver256.github.io/kinloom/exploring/person-profile) (source: [`apps/docs/content/docs/exploring/person-profile.mdx`](../../apps/docs/content/docs/exploring/person-profile.mdx)) and [Inspect photos and original scans](https://tiberriver256.github.io/kinloom/exploring/inspect-photos-and-scans) (source: [`apps/docs/content/docs/exploring/inspect-photos-and-scans.mdx`](../../apps/docs/content/docs/exploring/inspect-photos-and-scans.mdx)). This companion guide covers `[[media:...]]` YAML syntax, crop bounds, archive validation, living-person privacy checks, and multi-format output.

Inline document strips place cropped handwriting excerpts, census rows, or full scans directly between narrative paragraphs in `data/narratives.yaml`. Readers see the original record in context and can select the strip to inspect the full scan at high zoom.

## Directive syntax and six supported forms

Place each `[[media:...]]` directive on its own standalone line in a narrative's `body_md` field, separated from surrounding paragraphs by blank lines. Directives inside triple-backtick fenced code blocks (`` ``` ``) are ignored by the parser, validator, and renderer.

| Directive form | Crop behavior | Caption source |
| --- | --- | --- |
| `[[media:<mediaId>]]` | Full image | Media item `caption` |
| `[[media:<mediaId>\|<caption text>]]` | Full image | Explicit caption after `\|` |
| `[[media:<mediaId>#<calloutId>]]` | Named callout `bbox` from `data/media.yaml` | Callout `note`, then media `caption` |
| `[[media:<mediaId>#<calloutId>\|<caption text>]]` | Named callout `bbox` from `data/media.yaml` | Explicit caption after `\|` |
| `[[media:<mediaId>@<x>,<y>,<w>,<h>]]` | Custom normalized crop rectangle | Matched callout `note`, then media `caption` |
| `[[media:<mediaId>@<x>,<y>,<w>,<h>\|<caption text>]]` | Custom normalized crop rectangle | Explicit caption after `\|` |

### Normalized crop coordinates (`@x,y,w,h`)

Custom crop boxes use four comma-separated numbers normalized to `[0, 1]` relative to the image width and height:

- `x` and `y`: Top-left corner of the crop box (`0 <= x < 1`, `0 <= y < 1`).
- `w` and `h`: Width and height of the crop box (`w > 0`, `h > 0`, `x + w <= 1`, `y + h <= 1`).

If an `@x,y,w,h` box matches an existing callout rectangle on that media item within `0.0001`, Kinloom links that callout automatically so its note and viewer highlight stay connected.

### Caption fallback order

When rendering a strip, `resolveInlineMediaStrip()` resolves the caption in this exact priority order:

1. Explicit caption text after `|` in the directive.
2. The matched callout's `note` field in `data/media.yaml` (when referencing `#<calloutId>` or matching a callout's bounding box).
3. The media item's `caption` field in `data/media.yaml`.

## Worked examples from the demo archive

The public-domain demo archive (`examples/demo/data/narratives.yaml`) embeds named callout strips inside Abraham Lincoln's biography:

```yaml
body_md: |
  In May 1849, he received U.S. Patent No. 6,469 for buoying river vessels over shoals.[^src_nara_patent_6469|med_scan_nara_patent_6469_petition]

  [[media:med_scan_nara_patent_6469_petition#patent-6469-residence|U.S. Patent Office jacket for Abraham Lincoln’s 1849 river-vessel patent in Springfield, Illinois]]

  The 1850 and 1860 federal censuses record the growing Eighth Street household in Springfield.[^src_census_1850_springfield][^src_census_1860_springfield]

  [[media:med_scan_census_1850#census-1850-lincoln-row|Lines 32–35 of the 1850 Springfield federal census listing Abram, Mary, and Robert Lincoln]]
```

Named callouts (`#patent-6469-residence`, `#census-1850-lincoln-row`) are defined under `callouts:` on the corresponding `data/media.yaml` entry, keeping coordinates reusable across narratives and the scan viewer.

## Archive validation rules

`validateArchive()` (run by `npx kinloom verify`) calls `validateNarrativeInlineMediaStrips()` on every narrative containing `[[media:` outside fenced code blocks. It reports three error classes:

| Validation error | Cause |
| --- | --- |
| `Narrative '<id>' contains malformed inline media strip '<line>'.` | Invalid syntax, unsupported characters in an ID, missing coordinates, or out-of-bounds `@x,y,w,h` values. |
| `Narrative '<id>' embeds unknown inline media_id '<mediaId>'.` | The referenced `<mediaId>` does not exist in `data/media.yaml`. |
| `Narrative '<id>' references unknown callout '<calloutId>' on media '<mediaId>'.` | The referenced `#<calloutId>` does not match any `callouts[].id` on that media item. |

## Living-person privacy and multi-format output

Inline document strips enforce fail-closed living-person privacy and adapt cleanly across web profiles, printed Family Books, and audio feeds.

### Fail-closed living-person privacy checks

`resolveInlineMediaStrip()` runs on both raw and pre-filtered archive collections and returns `null` (omitting the strip) if any of these conditions hold:

- The referenced `mediaId` is missing or is not a previewable raster image (for example, an audio clip or multi-page PDF).
- Any person linked via `person_id` or `person_ids` is marked `is_living: true` or has a redacted `'Living'` placeholder name in `peopleById`.

### Web profiles, Family Books, and podcasts

- **Web Person Profiles and Stories:** Renders a clickable strip displaying **Read the handwriting** when the media item has a `transcription`, `translation`, or `callouts`, or **View full scan** otherwise. Selecting the strip opens the full-screen viewer zoomed directly to the callout or custom crop box.
- **Family Books:** `bookIrCompiler.ts` compiles explicit strips in biographies into inline book exhibits (`panoramic-strip`, `landscape-card`, or `portrait-card`), applies living-person privacy redaction, and deduplicates those media IDs against automatic proof exhibits. See [Archival hardcover book publishing](../book-publishing.md).
- **Podcast episodes and plain text:** `stripMarkdownToPlainText()` in `packages/core/src/podcast/extractEpisodes.ts` calls `stripInlineMediaStripDirectives()` before generating episode descriptions, transcripts, and audio scripts so raw `[[media:...]]` lines never appear in RSS feeds or spoken narration.

## Related topics

- [Cite family sources](citing-family-sources.md)
- [Protecting living relatives in your family archive](protecting-living-relatives.md)
- [Archival hardcover book publishing](../book-publishing.md)
- [Core SDK reference (`@kinloom/core`)](../developers/core-sdk-reference.md)

## Troubleshooting

### Strip does not render in the web app

Confirm that the directive sits on its own line outside any fenced code block, points to a previewable image item in `data/media.yaml`, and is not linked to a living person. Run `npx kinloom verify` to catch typos in `mediaId`, `calloutId`, or `@x,y,w,h` bounds.

### `npx kinloom verify` reports a malformed inline media strip

Check that `@x,y,w,h` contains four finite numbers inside `[0, 1]` with `w > 0`, `h > 0`, `x + w <= 1`, and `y + h <= 1`, and that `mediaId` and `calloutId` use only letters, digits, `.`, `_`, `:`, or `-`.

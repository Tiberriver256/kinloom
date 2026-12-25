# Cite family sources with the Genealogical Proof Standard

> **Canonical User Guide:** For step-by-step web instructions on reviewing citations, read [Check sources, citations, and discrepancies](https://tiberriver256.github.io/kinloom/exploring/evidence-and-sources) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/exploring/evidence-and-sources.mdx`](../../apps/docs/content/docs/exploring/evidence-and-sources.mdx)). This companion guide covers the Genealogical Proof Standard (GPS) three-layer taxonomy, Do and Don't citation examples, and `data/sources.yaml` / `data/events.yaml` schemas.

A family tree without citations is a collection of rumors. Clear citations let your cousins verify where a date or birthplace came from, inspect the underlying record themselves, and build on your research instead of repeating it. This guide shows you how to classify family records using the Genealogical Proof Standard (GPS) and attach clean citations in Kinloom.

## Understand the three GPS layers

Professional genealogists separate **Sources**, **Information**, and **Evidence** into three distinct layers. Keeping those layers apart prevents you from trusting a sleek database index more than a faded certificate—or from trusting every line on an official certificate equally.

| GPS layer | Categories | Description |
| --- | --- | --- |
| **Source** | **Original**, **Derivative**, **Authored** | The physical or digital artifact itself—whether it was created at the time, copied from an earlier record, or written by synthesizing multiple records. |
| **Information** | **Primary**, **Secondary**, **Indeterminate** | The informant's closeness to a specific fact inside a source: firsthand witness (Primary), secondhand report (Secondary), or unknown informant (Indeterminate). |
| **Evidence** | **Direct**, **Indirect**, **Negative** | How a piece of information answers your specific research question: states the answer outright (Direct), requires combining clues (Indirect), or draws meaning from an expected record's absence (Negative). |

Consider a death certificate for Sidney Jones. The certificate is an **Original** source. The attending physician's statement of the death date is firsthand (**Primary**) information, while the parents' birthplaces—supplied by a grieving cousin who wasn't alive when Sidney's parents were born—are secondhand (**Secondary**) information. Both live on the same page, which is why you evaluate each claim separately rather than labeling the whole document trustworthy or untrustworthy.

## Classify Original, Derivative, and Authored sources

When you add a record to `data/sources.yaml` in Kinloom, start by identifying which of the three GPS source classes it belongs to:

- **Original sources** are records created at or near the time of an event, or the first recorded version of a fact. Examples include an original state birth or death certificate, a federal census population schedule image, a military service file, or a family Bible entry written when each child was born.
- **Derivative sources** are created from an earlier record by transcribing, abstracting, indexing, or compiling it. Examples include a transcribed cemetery database, an online census index without an attached image, a probate abstract, or a newspaper obituary. Every copying step can introduce typos, so use derivative sources as clues to locate the original record.
- **Authored sources** are works written by an author who weighed multiple records or memories to tell a story or make an argument. Examples include a county history book, a published family memoir, a genealogical journal article, or a written proof summary.

## Compare Do and Don't citation examples

A strong citation answers five questions: **who** created the record, **what** it is titled, **when** it was created, **where** within the record the fact appears, and **where** another relative can find it today. Use the Do and Don't pairings below when cataloging common family records.

### Vital certificates (Original source)

**Do:**

> Illinois Department of Public Health, Certificate of Death no. 4182 (March 14, 1962), Sidney Jones, Sangamon County; digital image, Illinois State Archives, Springfield, Illinois.

**Don't:**

> Death certificate from Ancestry.

The first citation identifies the issuing agency, certificate number, date, subject, county, and repository so any relative can request or verify the exact record.

### Federal census rolls (Original source)

**Do:**

> 1920 U.S. census, Cook County, Illinois, population schedule, Chicago Ward 18, enumeration district (ED) 1042, sheet 7A, dwelling 84, family 112, Zhang Wei household; NARA microfilm publication T625, roll 329.

**Don't:**

> 1920 census, Chicago, Zhang Wei.

Including the enumeration district, sheet, dwelling, and family numbers lets another researcher jump straight to the right line on a multi-hundred-page roll.

### Family Bibles (Original or Derivative source)

**Do:**

> Garcia Family Bible (Philadelphia: A. J. Holman & Co., 1894), Births page, entry for Alex Garcia (born June 4, 1901); privately held by the Garcia family, Springfield, Illinois; photographed April 12, 2024. Note: publication year 1894 confirms the 1901 entry could be contemporaneous.

**Don't:**

> Family Bible says Alex was born in 1901.

Recording the Bible's publication year is essential: if a Bible was printed in 1920, an entry for an 1895 birth was copied years later as a **Derivative** record rather than recorded at the time.

### Newspaper obituaries (Derivative source)

**Do:**

> "Sidney Jones, Longtime Storekeeper, Dies at 64," *Illinois State Journal* (Springfield, Illinois), March 16, 1962, p. 12, col. 3; digital image, Springfield Public Library Local History Collection.

**Don't:**

> Newspaper clipping in Aunt Maria's box.

Always record the newspaper title, city, publication date, page, and column. Obituaries are **Derivative** sources that frequently contain small errors in birth years or maiden names, so treat them as leads to corroborate against vital records.

## Record sources and citations in Kinloom

Kinloom stores each reusable source once in `data/sources.yaml` and attaches specific page, roll, or certificate details (`citation_detail`) wherever that source supports an Event, Place, or Narrative.

```yaml
# data/sources.yaml
- id: src_1920_census_cook_il
  citation: >-
    1920 U.S. census, Cook County, Illinois, population schedule, Chicago
    Ward 18; NARA microfilm publication T625, roll 329.
  author: U.S. Bureau of the Census
  publisher: National Archives and Records Administration
  source_type: census
  repository: National Archives (NARA)
  url: https://archive.example.com/records/1920-cook-county-ed1042
```

When you cite that source on an event in `data/events.yaml`, add the exact location within the record in `citation_detail` and set `confidence` (`high`, `medium`, or `low`) to reflect how directly the record supports the claim:

```yaml
sources:
  - source_id: src_1920_census_cook_il
    confidence: high
    claimed_date: "1920-01-12"
    citation_detail: "ED 1042, sheet 7A, dwelling 84, family 112, Zhang Wei"
    scan_url: /media/scans/1920-census-zhang-wei.jpg
    scan_title: "1920 Census — Zhang Wei household"
```

## Review and audit citations in the web interface

You can check citation coverage across your entire archive without editing YAML files:

1. In the top navigation bar, select **Evidence** to open **Evidence & Sources**.
2. Go to the **Sources & Citations** tab to browse the **Source Registry** and see how many events cite each source.
3. Select **Inspect Source** on any entry to open the **Source Inspector**, preview linked record scans, or select **Copy Citation** to copy the formatted citation text.
4. Go to the **Needs Citation** tab to find family-memory entries and imported tree facts that don't have a documentary source yet.

## Related topics

- [Record and preserve family oral histories](recording-oral-histories.md)
- [Preserve and resolve conflicting family memories](resolving-conflicting-memories.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### Event shows a `Family memory` badge instead of `Cited`

An event displays **Family memory** when it has no attached documentary source or links only to an unverified tree entry. Add a cataloged record to `data/sources.yaml` and reference its `id` in the event's `sources` list with `citation_detail` so the badge updates to **Cited**.

### Record scan does not open from the Source Inspector

Confirm that `scan_url` on the citation (or `file` in `data/media.yaml`) starts with a valid archive media path such as `/media/scans/...` and that the file was uploaded or synced to storage. If the scan belongs to a person classified as living, Kinloom blocks the upload with `422 LIVING_MEDIA_FORBIDDEN` in `public` mode and by default in `private` mode (`privacy.stripLivingPortraits: true`); on a private archive, an administrator can set `privacy.stripLivingPortraits: false` to permit living-linked API or CLI uploads (the browser uploader still blocks living targets) while public builds and PDF/EPUB exports remain fail-closed.

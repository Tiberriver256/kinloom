# Protecting living relatives in your family archive

> **Canonical User Guide:** For step-by-step web instructions, read [How Kinloom protects living relatives](https://tiberriver256.github.io/kinloom/exploring/living-relatives-privacy) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/exploring/living-relatives-privacy.mdx`](../../apps/docs/content/docs/exploring/living-relatives-privacy.mdx)). This companion guide covers archival cutoff rules, undated historical ancestors, and CLI verification commands.

Sharing family history shouldn't mean putting living relatives' personal details on the open web. Kinloom's **Living Privacy Rule** automatically redacts names, exact birth dates, portraits, home addresses, and private life events for living family members whenever your archive is viewed publicly or exported.

The same privacy rules run across web pages, search results, **Family Tree** views, **Biographies**, **Family Stories**, and GEDCOM exports—so you don't have to hide details by hand in multiple places.

## How Kinloom determines whether a Person is Living

Kinloom evaluates three rules in order to determine whether a **Person** is protected as **Living**:

1. **Explicit living status:** If you set **Living status** to **Living person** (`is_living: true`), Kinloom always treats that relative as living.
2. **Recorded death or burial:** If a death date or burial event is recorded (and **Living status** is set to **Deceased ancestor**), Kinloom treats that ancestor as deceased.
3. **100-year privacy cutoff:** If no death or burial record exists, Kinloom checks the person's birth year—or, if birth is blank, their earliest recorded event year. Anyone born within the last 100 years (configured by `livingCutoffYears`, which defaults to `101`, so anyone born after `currentYear - 101`) is automatically treated as living.

If both birth and death dates are blank (and **Living status** isn't explicitly set to **Living person**), Kinloom defaults that undated **Person** to deceased—not living. On **People**, marked living relatives appear under **Living relatives** (**Living**), whereas unmarked people with blank dates appear under **By Generation** with `Dates unknown`. Always set **Living status** to **Living person** explicitly for any living relative (such as a child or grandchild) whose birth date is blank.

## What family members, guests, and public visitors see

Kinloom protects living relatives across three access levels: a **signed-in family account** on a private archive (the default), a **temporary guest link** (Family Guest Pass) on a private archive, and a **public archive** (open to anyone with the link). Here's how living relatives appear in each mode:

| Archive detail | Lasting family account (private) | Temporary guest link (private) | Public archive | Description |
| --- | --- | --- | --- | --- |
| Without sign-in or link | Sign-in screen only (zero names) | Sign-in screen only (zero names) | Deceased records; living shown as `Living` | Blocks anonymous browsing of private family archives |
| Name on **People** and **Family Tree** | Full name shown (for example, `Alex Garcia`) | Full name shown (read-only) | Replaced with `Living`; surname and alternate names cleared | Prevents public search indexing of living relatives |
| Birth date | Birth year only by default (`b. 1984 · Living`); full birth date when `privacy.privateModeShowsBirthDate: true` | Birth year only by default (`b. 1984 · Living`); full birth date when `privacy.privateModeShowsBirthDate: true` | Cleared completely | Protects full dates of birth from identity theft; public builds and PDF/EPUB exports always exclude them |
| Portraits and **Photos & Documents** | Stripped by default and blocked in the browser uploader; portraits and API/CLI uploads allowed on private archives when `privacy.stripLivingPortraits: false` | Stripped by default; visible when `privacy.stripLivingPortraits: false` (read-only) | Always stripped and blocked | Keeps photos of living relatives off public builds and PDF/EPUB exports |
| Street addresses and residence spans | Stripped by default | Stripped by default | Stripped | Prevents exposing current or recent home locations |
| Living-only **Life Timeline** events | Year shown; location and exact date omitted | Year shown; location and exact date omitted | Hidden completely | Keeps private milestones out of public timelines |
| Shared events with deceased ancestors | Year shown; location omitted | Year shown; location omitted | Living names replaced with `Living`; summary redacted | Preserves ancestor timelines without naming living people |
| **Biographies**, **Family Stories**, and **Family Notes** | Full text shown; members can read and post notes | Full text shown; read-only notes and stories (no posting, podcast, or calendar feeds) | Stories about living relatives only are hidden completely; mixed stories replace living names with `Living` and remove living links; no posting | Prevents accidental name and story leaks in published writing |
| Podcast feeds (`/api/podcast/*`) | Deceased-only episodes via encrypted personal link; generated text, chapters, and transcripts scrubbed; living-linked artwork stripped | Unavailable (guest links can still play audio on the website) | Deceased-only episodes; generated text, chapters, and transcripts scrubbed; living-linked artwork stripped | Spoken recordings are not automatically redubbed; see [Built-in podcast feeds](../podcast-feeds.md) |
| GEDCOM exports | Marked `1 RESN CONFIDENTIAL`; places and notes omitted | Marked `1 RESN CONFIDENTIAL`; places and notes omitted | Already-redacted `Living` records omitted by default | Carries privacy flags into external genealogy tools |

## Keeping undated historical ancestors visible with estimated decades

Because blank birth and death dates default to deceased, any living relative missing a birth date (such as a grandchild) will be treated as deceased unless you set **Living status** to **Living person** explicitly. On **People**, verify that living relatives appear under **Living relatives** rather than under **By Generation** with `Dates unknown`.

For an 1800s ancestor whose exact birth and death dates are unknown, entering an estimated birth decade such as `188X` (the 1880s) or an approximate year such as `1885~` in **Birth date (optional)**—and confirming **Living status** is set to **Deceased ancestor**—places them accurately on timelines and era filters and prevents a later event year inside the 100-year cutoff from classifying them as living.

For example, if Zhang Wei's great-grandmother appears in an 1890 local register with no recorded birth or death date, entering `186X` (or `1865~`) and confirming **Living status** is set to **Deceased ancestor** keeps her profile accurately dated and visible to family readers.

## Marking a relative as living or deceased

Follow these steps whenever you add a living relative or update a relative's status:

1. In the top navigation bar, go to **People** and select the relative's name to open their **Person Profile**.
2. In the profile header, select **Edit**.
3. Under **Living status**, select **Living person** or **Deceased ancestor**.
   - When you select **Living person**, Kinloom displays the **Privacy Shield active** notice and clears any recorded death date when you save.
   - When you select **Deceased ancestor**, the **Death date (optional)** field appears so you can record a death date or estimated birth decade.
4. Select **Save Changes** (or **Save to Archive** when creating a new record) to record the update in **Revision History**.

## Verifying redacted public views before sharing

Before you share a public archive link with extended relatives or community researchers, verify that every living relative is properly redacted.

### Check the live site in a private browser window

1. Open a new private or incognito browser window so you aren't signed in as a family editor.
2. Go to your archive URL (for example, `https://archive.example.com`) and select **People** in the top navigation bar.
3. Search for a living relative's name (such as `Sidney Jones`) using **Search (/)**. Confirm zero unredacted results appear for that name.
4. Go to **Tree** and open the branch containing living family members. Confirm each living relative displays as `Living` with no portrait or birth date.
5. Open one **Biography** or **Family Story** that mentions a living relative. Confirm their name appears as `Living`.

### Run automated privacy checks from the command line

If you maintain your archive from a local repository, run Kinloom's built-in privacy checks before syncing or publishing:

```bash
npx kinloom verify
npx kinloom pronounce audit --strict
```

`npx kinloom verify` compiles your archive in both private and public modes, checks for living-person names in public events, captions, and citations, and scans `data/*.yaml` for Social Security Number patterns. `npx kinloom pronounce audit --strict` confirms that zero living people have pronunciation entries.

## Related topics

- [Recording approximate and uncertain historical dates](entering-uncertain-dates.md)
- [Importing and exporting family trees with GEDCOM](importing-and-exporting-gedcom.md)
- [Manage access control and living-person privacy](../admin/access-and-privacy.md)
- [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### "422 LIVING_MEDIA_FORBIDDEN" when uploading a photo or document

When `privacy.stripLivingPortraits` is `true` (default) or the archive runs in `public` mode, Kinloom blocks media uploads linked to any **Living** person—either directly on a **Person Profile** or through an event that includes a living participant—before any file reaches storage. If the person is a deceased ancestor whose dates are missing, open their **Person Profile**, select **Edit**, set **Living status** to **Deceased ancestor**, add a death date or estimated birth decade (`188X`), and retry the upload. On a private archive, an administrator can set `privacy.stripLivingPortraits: false` in `kinloom.config.yaml` to allow living-linked API or CLI uploads (the browser uploader still blocks living targets) while keeping public builds and PDF/EPUB exports fail-closed.

### A 19th-century ancestor appears as "Living" in public views

That ancestor likely has **Living status** set to **Living person**, or has a recorded birth date (or earliest event year with no death date) inside the 100-year privacy cutoff. Open their **Person Profile**, select **Edit**, select **Deceased ancestor**, and enter either a death date or an estimated historical birth decade (such as `187X`).

### An event summary shows "Living relative record (location and exact date omitted)."

Kinloom replaces event summaries and clears locations on events that include a **Living** participant in private mode (and hides living-only events in public mode). If all participants are deceased ancestors, update each ancestor's **Living status** to **Deceased ancestor** with a death date or pre-cutoff birth estimate.

# Importing and exporting family trees with GEDCOM

> **Canonical User Guide:** For step-by-step browser export instructions, read [Export your family tree for another genealogy app](https://tiberriver256.github.io/kinloom/exploring/export-family-tree) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/exploring/export-family-tree.mdx`](../../apps/docs/content/docs/exploring/export-family-tree.mdx)). This companion guide covers GEDCOM 5.5.1 vs. 7.0 differences, `npx kinloom slice-gedcom` CLI imports, and encoding recovery.

A **GEDCOM** (Genealogical Data Communication) file is a portable text file for moving family tree records between Kinloom and other genealogy programs. Whether you're bringing in years of research from another app or sharing a family branch with a cousin, Kinloom supports both importing and exporting GEDCOM data while respecting your **Living Privacy Rule**.

Before you import, edit, or convert any tree file, save an untouched, dated backup copy in a safe folder (for example, `jones-family-2026-11-30-backup.ged`).

## Choosing between GEDCOM 5.5.1 and GEDCOM 7.0

Genealogy programs use two main GEDCOM versions today. Check which version your destination program accepts before sharing a file. If you're unsure, keep your Kinloom GEDCOM 7.0 file as your archival copy and export UTF-8 GEDCOM 5.5.1 from your desktop software when sharing with older tools.

| Feature | GEDCOM 5.5.1 (`.ged`) | GEDCOM 7.0 (`.ged` and `.gdz`) | Practical impact |
| --- | --- | --- | --- |
| File packaging | Plain `.ged` text file only | `.ged` text file or `.gdz` (GEDZip) archive bundling photos with tree data | GEDCOM 7.0 lets compatible apps bundle media alongside tree records |
| Character encoding | Mixed legacy encodings (ANSEL, Windows-1252, UTF-16, or UTF-8) | Strict UTF-8 only | GEDCOM 7.0 prevents scrambled accents (`ñ`, `ö`, `é`) and non-Latin scripts |
| Line-length limits | Strict 255-character wrapping with `CONC` and `CONT` tags | No line-length limit; clean `CONT` line breaks | GEDCOM 7.0 eliminates split words and broken URLs in long notes |
| Custom extension tags | Unstandardized underscore tags (`_TAG`) | Underscore tags declared with schemas inside `HEAD.SCHMA` | GEDCOM 7.0 documents custom fields clearly across tools |
| Program compatibility | Accepted by nearly every desktop and web genealogy program | Supported by Kinloom exports and modern genealogy tools | Check the receiving program's import list before choosing a format |

## Exporting a GEDCOM 7.0 file from Kinloom

Kinloom exports clean, UTF-8 **GEDCOM 7.0** (`.ged`) files directly from your browser. Every export converts EDTF dates into standard GEDCOM dates (for example, `1884~` exports as `ABT 1884` and `188X` exports as `BET 1880 AND 1889`), includes `FAM` marriage and parent-child links, attaches `SOUR` citations with `PAGE` details, and stamps `1 RESN CONFIDENTIAL` on living relatives.

### Export a filtered group or full archive

1. In the top navigation bar, go to **People**.
2. Optional. Narrow the list using the branch, era, or search filters so your export covers only the relatives you want to share.
3. At the bottom of the directory, select **Export GEDCOM (N)** (where `N` is the number of people currently shown).

### Export a single Person Profile

1. In the top navigation bar, go to **People** and select the relative's name to open their **Person Profile**.
2. In the profile action bar, open `⋯` (**More Actions**) and select **Export GEDCOM**.

> **Note:** Public-archive exports omit living relatives who have already been redacted to `Living`. In private mode, Kinloom omits living relatives' places and event notes and exports only the birth year when allowed by your privacy settings.

## Importing a GEDCOM file into Kinloom

Kinloom's command-line tool includes `slice-gedcom` to extract a clean family branch from a combined GEDCOM 5.5.1 or 7.0 file into Kinloom's YAML archive files (`data/people.yaml`, `data/events.yaml`, `data/places.yaml`, `data/sources.yaml`, and `data/kinship.yaml`).

Run `npx kinloom slice-gedcom` from your archive folder to import a branch starting from a focus ancestor:

```bash
npx kinloom slice-gedcom \
    --input INPUT_GEDCOM_PATH \
    --out OUTPUT_DATA_DIR \
    --root "ROOT_PERSON"
```

Replace the following:

- `INPUT_GEDCOM_PATH`: Path to your UTF-8 `.ged` file (for example, `./backups/jones-family.ged`).
- `OUTPUT_DATA_DIR`: Folder where Kinloom writes the YAML files (for example, `./data`).
- `ROOT_PERSON`: Full name (such as `"Sidney Jones"`) or GEDCOM ID (such as `@I1@`) of your focus ancestor.

The output is similar to the following:

```text
Sliced GEDCOM from @I1@ into /path/to/data: 48 people, 112 events, 19 places, 14 sources, 64 kinship edges.
```

During import, `slice-gedcom` normalizes birth surnames as primary names while keeping married names under alternate names, converts GEDCOM dates (`ABT`, `BEF`, `AFT`, `BET ... AND`, `FROM ... TO`, and Old Style split years) into EDTF, and applies the 100-year living-person privacy rule automatically. After reviewing the generated YAML files, run `npx kinloom seed` to load them into your archive.

## How marriages (`FAM`) and custom `_TAG` fields behave

Genealogy apps store couples and their children in `FAM` (family) records rather than inside individual person records. When you import a GEDCOM file, Kinloom reads each `FAM` record's partners (`HUSB`, `WIFE`), children (`CHIL`), marriage events (`MARR`), and divorce events (`DIV`), turning them into kinship links and shared family milestones.

Many desktop programs also add custom tags that start with an underscore (such as `_MILT`, `_UID`, or `_PHOTO`). Kinloom imports recognized media metadata tags (`_MTYPE`, `_WDTH`, `_HGHT`) on `OBJE` records and ignores unrecognized program-specific underscore tags so they don't clutter your **Person Profile** pages. Keep your original `.ged` backup if you ever need to reference app-specific custom tags later.

## Related topics

- [Recording approximate and uncertain historical dates](entering-uncertain-dates.md)
- [Protecting living relatives in your family archive](protecting-living-relatives.md)
- [Manage access control and living-person privacy](../admin/access-and-privacy.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### Accented letters or non-Latin names look scrambled after import

If names such as `Alex García`, `Renée`, `Björn`, or Cyrillic and Chinese characters appear with garbled symbols (like `GarcÃ­a` or `?`), nothing is wrong with your family tree. The program that created the `.ged` file exported it using legacy **ANSEL** or **Windows-1252** character encoding instead of **UTF-8**, and Kinloom reads `.ged` files as UTF-8.

To recover clean names without losing data:

1. Open your tree in the original genealogy program and choose its GEDCOM export option again.
2. Under character set or encoding, select **UTF-8** (instead of ANSEL, ASCII, or ANSI) and save a new `.ged` file.
3. If the original program isn't available, open a copy of your `.ged` file in a plain-text editor that supports encoding conversion (such as Visual Studio Code or Notepad++), confirm the accented names look right, and save the copy with **UTF-8** encoding.
4. Re-run `npx kinloom slice-gedcom` using the new UTF-8 file.

### "`--input` GEDCOM file path is required."

The `slice-gedcom` command needs the path to your `.ged` file. Include `--input ./path/to/tree.ged` in your command.

### "`--root` person xref (e.g. @I1@) or full name is required."

Kinloom needs a starting **Person** to build your family branch. Pass `--root` with either the person's full name in quotation marks (for example, `--root "Zhang Wei"`) or their GEDCOM identifier (for example, `--root @I1@`).

### "Anomalies (N): ..." appears during import

Kinloom prints an anomaly summary when the source GEDCOM file contains unusual records—such as missing place names, dates that couldn't be parsed, or broken cross-references. Review the listed items in your generated YAML files, fix any unclear dates using [Recording approximate and uncertain historical dates](entering-uncertain-dates.md), and keep your original `.ged` backup for reference.

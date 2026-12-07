# Kinloom Full-Book Publishing Engine

A data-agnostic, multi-format genealogy book publishing pipeline that transforms any canonical Kinloom `archive.json` bundle into three print- and reader-ready editions:

- **Portrait Print PDF** (`8.5 × 11 in`, even imposition, monotonic folios, clickable TOC & Master Index)
- **Landscape Monograph PDF** (`11 × 8.5 in`, wide-format 3-column compendia and cartographic plates)
- **Hardened Kindle EPUB 3.0** (validated with W3C `EPUBCheck 5.1.0` — zero fatals, zero errors, zero warnings)

## Architecture

| Module              | Responsibility                                                                                                                                                                                                                                                        |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kinloom_data.py`   | Single-source archive loader: living-relative privacy masking (`Living`), event/place/media normalization, branch grouping, community portraits, lore-vs-records extraction, open mysteries, pronunciation & patronymic normalization, and repository reconciliation. |
| `kinloom_charts.py` | 300 DPI Matplotlib + GeoPandas archival graphics: multi-generation pedigree charts, immediate family trees, transatlantic & regional migration atlases with collision-free labeling, personal route maps, and lifespan timelines.                                     |
| `kinloom_book.py`   | Typst 0.13 monograph generator (Portrait & Landscape) with branch-grouped Sources & Citations compendia, fleuron-separated continuous biographies, native multi-column Master Indexes, and hardened EPUB 3.0 builder.                                                 |
| `kinloom_audit.py`  | End-to-end build runner and automated preflight auditor (pedigree collisions, living-person privacy verification, atlas fill & label overlap checks, duplicate-image detection, pixel-level whitespace audit, and `EPUBCheck` verification).                          |

## Usage

### Build the public Lincoln & Todd Demo edition

```bash
python3 scripts/book-engine/kinloom_audit.py demo
```

### Build an unabridged edition from any Kinloom archive JSON

```bash
python3 scripts/book-engine/kinloom_audit.py \
  --archive /path/to/archive.json \
  --media-dir /path/to/media \
  --slug family_edition \
  --title "Example Family History" \
  --unabridged
```

Outputs and intermediate build artifacts default to `.cache/book-engine/` (overridable via `KINLOOM_BOOK_OUT_DIR`, `KINLOOM_BOOK_WORK_DIR`, and `KINLOOM_GEO_DIR`).

## Requirements

- Python 3.11+ with `matplotlib`, `geopandas`, `shapely`, `numpy`, `Pillow`, `pypdf`, `pypdfium2`
- `typst` CLI (0.13+)
- Optional: W3C `epubcheck` (5.1.0+) for EPUB 3.0 validation

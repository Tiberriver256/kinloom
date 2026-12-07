#!/usr/bin/env python3
"""kinloom_book.py — Unified 8-Segment Kinloom Full-Book Compiler (Portrait PDF, Landscape PDF, Kindle EPUB 3.0).

Assembles all 8 segments from a single canonical Kinloom archive:
  1. Cover, Contents & How to Read This Book
  2. Multi-Generation Pedigree & Branch Overview
  3. Family Migration Atlas & Parallel Historical Timeline
  4. Homestead, Parish & Community Portraits
  5. Biographical Profiles (with footnote-linked documents, timelines, family trees, route maps & Sources)
  6. Heirloom & Portrait Gallery + Family Lore vs. Surviving Records
  7. Open Research Questions + Names, Patronymics & Pronunciation Guide
  8. Master Index of Persons & Places + Archive Source Directory
"""
from __future__ import annotations

import io

import html
import json
import os
import re
import shutil
import uuid
import zipfile
from collections import defaultdict
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
import typst

from kinloom_data import plural


def t_esc(s: str | None) -> str:
    if not s:
        return ""
    s = str(s).replace("\u2122", "").replace("\u00ae", "").replace("\\", "\\\\")
    for ch in ("#", "$", "@", "<", ">", "*", "_", "`", "[", "]", "~"):
        s = s.replace(ch, "\\" + ch)
    return s


def h_esc(s: str | None) -> str:
    return html.escape(str(s or "").replace("\u2122", "").replace("\u00ae", ""), quote=True)


def bringhurst_typst(s: str) -> str:
    t = t_esc(s)
    t = t.replace(" — ", "\u200a—\u200a")
    return t


def format_cite_ranges(nums: list[int]) -> str:
    if not nums:
        return ""
    s_nums = sorted(set(nums))
    ranges = []
    start = prev = s_nums[0]
    for n in s_nums[1:]:
        if n == prev + 1:
            prev = n
        else:
            ranges.append(f"{start}–{prev}" if prev > start else str(start))
            start = prev = n
    ranges.append(f"{start}–{prev}" if prev > start else str(start))
    return ", ".join(ranges)


def _bal_cols(items: list[str], k: int) -> list[list[str]]:
    lens = [len(x) + 35 for x in items]
    tot = sum(lens)
    target = tot / max(1, k)
    cols, cur, acc = [], [], 0.0
    for it, ln in zip(items, lens):
        if cur and len(cols) < k - 1 and (acc + ln * 0.5 > target):
            cols.append(cur)
            cur, acc = [], 0.0
        cur.append(it)
        acc += ln
    cols.append(cur)
    while len(cols) < k:
        cols.append([])
    return cols


def _typst_preamble(book: dict, edition_lbl: str, landscape: bool) -> str:
    coll = t_esc(book["collection_label"])
    title = t_esc(book["title"])
    if landscape:
        page_setup = f"""#set page(
  width: 11in, height: 8.5in,
  margin: (top: 12mm, bottom: 13mm, left: 14mm, right: 14mm),
  header: context {{
    let pg = counter(page).get().first()
    if pg <= 2 {{ return }}
    set text(font: ("Inter", "Noto Serif"), size: 6.4pt, fill: muted, tracking: 0.06em)
    grid(columns: (1fr, 1fr), align(left)[{coll}], align(right)[{t_esc(edition_lbl)}])
    v(-1.5pt); line(length: 100%, stroke: 0.4pt + rule)
  }},
  footer: context {{
    let pg = counter(page).get().first()
    if pg == 1 {{ return }}
    set text(font: ("Noto Serif", "Inter"), size: 7.4pt, fill: muted, number-type: "old-style")
    align(right)[#pg]
  }}
)"""
    else:
        page_setup = f"""#set page(
  paper: "us-letter",
  margin: (inside: 20mm, outside: 16mm, top: 16mm, bottom: 16mm),
  header: context {{
    let pg = counter(page).get().first()
    if pg <= 2 {{ return }}
    set text(font: ("Inter", "Noto Serif"), size: 6.5pt, fill: muted, tracking: 0.06em)
    if calc.odd(pg) {{
      grid(columns: (1fr, 1fr), align(left)[{title}], align(right)[{t_esc(edition_lbl)}])
    }} else {{
      grid(columns: (1fr, 1fr), align(left)[{t_esc(edition_lbl)}], align(right)[{title}])
    }}
    v(-1.5pt); line(length: 100%, stroke: 0.4pt + rule)
  }},
  footer: context {{
    let pg = counter(page).get().first()
    if pg == 1 {{ return }}
    set text(font: ("Noto Serif", "Inter"), size: 7.8pt, fill: muted, number-type: "old-style")
    if calc.odd(pg) {{ align(right)[#pg] }} else {{ align(left)[#pg] }}
  }}
)"""

    return f"""#let navy = rgb("#1B2A41")
#let rust = rgb("#8C381E")
#let cream = rgb("#F7F3E9")
#let ink = rgb("#1E1C1A")
#let muted = rgb("#5A5348")
#let rule = rgb("#C8BFA8")

#set document(
  title: "{title} ({t_esc(edition_lbl)})",
  author: "Kinloom Family History",
  description: "{t_esc(book['subtitle'])}",
)
#set text(font: ("Noto Serif", "Inter", "DejaVu Sans"), size: {"10.2pt" if book.get("unabridged") else "8.5pt"}, fill: ink, lang: "en", hyphenate: true, number-type: "old-style")
#set par(leading: {"0.60em" if book.get("unabridged") else "0.56em"}, justify: true)
{page_setup}

#let folio_range(lbl_s, lbl_e) = context {{
  let sp = counter(page).at(lbl_s).first()
  let ep = counter(page).at(lbl_e).first()
  if sp == ep [#box[p.~#sp]] else [#box[pp.~#sp–#ep]]
}}
#let folio_num(lbl_s, lbl_e) = context {{
  let sp = counter(page).at(lbl_s).first()
  let ep = counter(page).at(lbl_e).first()
  if sp == ep [#box[#sp]] else [#box[#sp–#ep]]
}}
#let page_ref(lbl_t) = context {{
  let p = counter(page).at(lbl_t).first()
  [#box[p.~#p]]
}}
"""


def build_typst_full_book(book: dict, assets_dir: Path, work_dir: Path, out_pdf: Path, landscape: bool) -> dict:
    edition_lbl = "Landscape Edition" if landscape else "Print Book Edition"
    ed_key = "landscape_folio" if landscape else "portrait_book"
    body_pt = "10.0pt" if book.get("unabridged") else "8.35pt"
    typ_parts = [_typst_preamble(book, edition_lbl, landscape)]
    plate_metrics = []
    manifest_images = []

    def _rel(p: Path) -> str:
        manifest_images.append(str(p))
        return os.path.relpath(p, work_dir)

    def _plate_mount(img_path: Path, fig_num: int, pl_obj: dict, slot_w_pt: float,
                     is_gallery: bool = False, compact: bool = False, opener_tl: bool = False) -> str:
        rel_p = _rel(img_path)
        aspect = float(pl_obj.get("aspect") or 1.25)
        is_pm = bool(pl_obj.get("is_plat_map"))
        if is_pm:
            max_h = (280.0 if landscape else 285.0) if is_gallery else (255.0 if landscape else 270.0)
        elif compact:
            max_h = 114.0 if landscape else 108.0
        elif aspect < 0.90:
            max_h = (198.0 if landscape else 180.0)
        elif aspect < 1.50:
            max_h = (176.0 if landscape else 146.0)
        elif is_gallery and slot_w_pt >= 450.0:
            max_h = (235.0 if landscape else 240.0)
        else:
            max_h = (158.0 if landscape else 120.0)
        if landscape and opener_tl and (not is_pm):
            max_h = min(max_h, 174.0)

        inner_w = max(72.0, slot_w_pt - 5.0)
        nat_h = inner_w / max(0.25, aspect)
        if nat_h <= max_h:
            ren_w, ren_h = inner_w, nat_h
        else:
            ren_h = max_h
            ren_w = ren_h * aspect

        plate_metrics.append({
            "edition": ed_key,
            "fig_num": fig_num,
            "is_plat_map": is_pm,
            "aspect": round(aspect, 3),
            "render_w_in": round(ren_w / 72.0, 2),
            "render_h_in": round(ren_h / 72.0, 2),
            "caption": pl_obj["caption"],
        })
        return (
            f'#block(breakable: false, width: 100%)['
            f'#align(center)[#box(fill: white, stroke: 0.45pt + rule, inset: 2pt)'
            f'[#image("{rel_p}", width: {ren_w:.1f}pt, height: {ren_h:.1f}pt)]] #v(3pt) '
            f'#set text(size: 6.4pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.42em); '
            f'#text(font: ("Inter", "Noto Serif"), weight: "bold", fill: rust)[FIG. {fig_num}] · _{t_esc(pl_obj["caption"])}_]'
        )

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 1 — COVER, CONTENTS & HOW TO READ THIS BOOK (pp. 1–2)
    # ═══════════════════════════════════════════════════════════════════════════
    _pl_toc_str = ", ".join(t_esc(ap["name"]) for ap in book["anchor_places"][:5]) + (f" & {len(book['anchor_places']) - 5} more communities" if len(book["anchor_places"]) > 5 else "")
    _br_chips_toc = [f"#box[#link(<seg-br-{b['key']}>)[{b['label']} #page_ref(<seg-br-{b['key']}>)]]" for b in book["branches"]]
    _br_toc_line = ("\\ #text(size: 7.1pt, fill: muted)[" + (" · ".join(_br_chips_toc[:2]) + "\\ " + " · ".join(_br_chips_toc[2:]) if len(_br_chips_toc) == 4 else " · ".join(_br_chips_toc)) + "]") if book.get("unabridged") else ""
    toc_rows = [
        f'  [#link(<seg-pedigree>)[*#text(fill: navy)[1. Multi-Generation Pedigree & Branch Overview]*]], [4-generation lineage around {t_esc(book["pedigree"]["focal_name"])}], [#align(right)[#link(<seg-pedigree>)[#folio_range(<seg-pedigree>, <seg-pedigree-end>)]]],',
        f'  [#link(<seg-atlas>)[*#text(fill: navy)[2. Family Migration Atlas & Historical Timeline]*]], [{len(book["atlas"]["hubs"])} mapped places · {book["year_min"]}–{book["year_max"]} chronology], [#align(right)[#link(<seg-atlas>)[#folio_range(<seg-atlas>, <seg-atlas-end>)]]],',
        f'  [#link(<seg-places>)[*#text(fill: navy)[3. Homestead, Parish & Community Portraits]*]], [{_pl_toc_str}], [#align(right)[#link(<seg-places>)[#folio_range(<seg-places>, <seg-places-end>)]]],',
        f'  [#link(<seg-bios>)[*#text(fill: navy)[4. Family Biographies]*]], [{len(book["profiles"])} full source-cited biographies with documents & maps{_br_toc_line}], [#align(right)[#link(<seg-bios>)[#folio_range(<seg-bios>, <seg-bios-end>)]]],',
        f'  [#link(<seg-gallery>)[*#text(fill: navy)[5. Heirloom Gallery & Family Lore vs. Records]*]], [{len(book["gallery"])} portraits & heirlooms · {len(book["lore_vs_records"])} family traditions examined], [#align(right)[#link(<seg-gallery>)[#folio_range(<seg-gallery>, <seg-gallery-end>)]]],',
        f'  [#link(<seg-research>)[*#text(fill: navy)[6. Open Mysteries & Names / Pronunciation Guide]*]], [{len(book["open_mysteries"])} open questions · {len(book["name_guide"]["pronunciations"])} pronunciation entries], [#align(right)[#link(<seg-research>)[#folio_range(<seg-research>, <seg-research-end>)]]],',
        f'  [#link(<seg-index>)[*#text(fill: navy)[7. Master Index of Persons & Places]*]], [{len(book["name_index"])} indexed names · {len(book["place_index"])} places · {len(book["repositories"])} archives], [#align(right)[#link(<seg-index>)[#folio_range(<seg-index>, <seg-index-end>)]]],',
    ]

    br_chips = " · ".join(f'{b["label"]} ({b["count"]})' for b in book["branches"])
    typ_parts.append(f"""
#place(top + left, hide(heading(level: 1)[Cover & Contents]))
#text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust, tracking: 0.12em)[KINLOOM FAMILY ARCHIVE · {edition_lbl.upper()}]
#v(4pt)
#text(size: 22pt, weight: "bold", fill: navy)[{t_esc(book["title"])}]
#v(2pt)
#text(size: 9.5pt, style: "italic", fill: muted)[{t_esc(book["subtitle"].replace("Unabridged Complete Family Monograph — All ", "Unabridged Family Monograph — ").replace("Photographs & 767", "Photographs, and 767"))}]
#v(8pt)
#rect(width: 100%, fill: cream, stroke: (left: 2.5pt + rust), inset: 8.5pt)[
  #set text(size: 8.4pt, fill: ink)
  Compiled from parish registers, federal and state censuses, county plat books, marriage and death certificates, military records, and family photographs, this complete volume brings together multi-generation pedigrees, migration maps, community portraits, full biographies, family lore, open research questions, and a cumulative index across four branches: *{t_esc(br_chips)}*.
]
#v(8pt)
#grid(columns: (1fr, 1fr, 1fr, 1fr), gutter: 8pt,
  rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 6.5pt)[#text(font: ("Inter", "Noto Serif"), size: 6.3pt, fill: muted)[SPAN]\\ #text(size: 12.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["year_min"]}–{book["year_max"]}]],
  rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 6.5pt)[#text(font: ("Inter", "Noto Serif"), size: 6.3pt, fill: muted)[PEOPLE IN ARCHIVE]\\ #text(size: 12.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["stats"]["total_people"]}]],
  rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 6.5pt)[#text(font: ("Inter", "Noto Serif"), size: 6.3pt, fill: muted)[PLACES & EVENTS]\\ #text(size: 10.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["stats"]["total_places"]}] #text(size: 6.8pt, fill: muted)[places] · #text(size: 10.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["stats"]["total_events"]}] #text(size: 6.8pt, fill: muted)[events]],
  rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 6.5pt)[#text(font: ("Inter", "Noto Serif"), size: 6.3pt, fill: muted)[SOURCES & IMAGES]\\ #text(size: 10.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["stats"]["total_sources"]}] #text(size: 6.8pt, fill: muted)[sources] · #text(size: 10.5pt, weight: "bold", fill: navy, number-type: "lining", number-width: "tabular")[{book["stats"]["total_media"]}] #text(size: 6.8pt, fill: muted)[images]],
)
#v(9pt)
#text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust, tracking: 0.1em)[CONTENTS]
#v(3pt)
#[#set par(justify: false, leading: 0.42em); #set text(hyphenate: false);
#table(
  columns: (42%, 42%, 16%),
  stroke: (x: none, y: 0.45pt + rule),
  inset: (x, y) => (left: if x == 0 {{ 0pt }} else {{ 4pt }}, right: if x == 2 {{ 0pt }} else {{ 4pt }}, top: 4.8pt, bottom: 4.8pt),
  fill: (_, row) => if row == 0 {{ cream }} else {{ none }},
  [*Section*], [*Highlights*], [#align(right)[*Pages*]],
{chr(10).join(toc_rows)}
)]
#v(1fr)
#line(length: 100%, stroke: 0.5pt + rule)
#v(4pt)
#grid(columns: (1fr, 1fr, 1fr), gutter: 10pt,
  [#set text(size: 7.1pt, fill: muted); *Family Collection*\\ {t_esc(book["title"])}\\ {book["year_min"]}–{book["year_max"]}],
  [#set text(size: 7.1pt, fill: muted); *Privacy & Sources*\\ Living Relatives Marked "Living"\\ {book["stats"]["total_sources"]} Primary Records],
  [#set text(size: 7.1pt, fill: muted); *Edition*\\ {t_esc(edition_lbl)}\\ Compiled December 2026],
)

#pagebreak(weak: true)
#place(top + left, hide(heading(level: 1)[How to Read This Book]))
#text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust, tracking: 0.12em)[ABOUT THIS BOOK]
#v(4pt)
#text(size: 15pt, weight: "bold", fill: navy)[How to Read This Family History]
#v(3pt)
#line(length: 100%, stroke: 0.8pt + navy)
#v(8pt)
#grid(columns: (1fr, 1fr), gutter: 16pt,
  [
    #text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust)[HOW THE VOLUME IS ORGANIZED]
    #v(3pt)
    This book moves from the wide view to the intimate. Start with the *Pedigree* and *Migration Atlas* to see how generations connect across countries and centuries, explore the *Community Portraits* of anchor towns and parishes, read the *Biographies* with their cited original records, browse the *Heirloom Gallery* and *Family Lore* comparisons, and use the *Open Mysteries*, *Names Guide*, and *Master Index* to continue the search.
    #v(8pt)
    #text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust)[APPROXIMATE & UNRECORDED DATES]
    #v(3pt)
    Where an exact birth or death date does not survive, approximate years estimated from census ages or parish registers are written with *ca.* (circa). When a death record has not yet been found, the life span is left open (such as *ca. 1835–?*) rather than guessed.
  ],
  [
    #text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust)[PRIVACY FOR LIVING RELATIVES]
    #v(3pt)
    To protect the privacy of living family members, birth years for all living relatives are withheld throughout every pedigree chart, family tree, biography, community roster, and index entry, and are labeled simply *Living*.
    #v(8pt)
    #text(font: ("Inter", "Noto Serif"), size: 7.4pt, weight: "bold", fill: rust)[SOURCES & DOCUMENT IMAGES]
    #v(3pt)
    {("Superscript numbers in each biography correspond to the numbered *Branch Sources & Citations* compendium at the end of that family branch." if book.get("unabridged") else "Superscript numbers in each biography correspond to the numbered *Sources* list at the end of that biography.")} Every historical document printed beside a biographical chapter comes directly from a source cited in that chapter, and images in the *Heirloom Gallery* are curated without repeating photographs already shown elsewhere.
  ]
)
#v(12pt)
#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 9pt)[
  #set par(justify: false, leading: 0.44em); #set text(size: 7.7pt, fill: ink, hyphenate: false)
  #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: navy, tracking: 0.08em)[VISUAL MAP & TREE KEY]
  #v(5pt)
  #grid(columns: (1fr, 1fr), gutter: 12pt,
    [
      #box(baseline: -2pt)[#line(length: 18pt, stroke: 1.4pt + rgb("#334155"))] #h(4pt) *Biological parent* connector\\
      #v(3pt)
      #box(baseline: -2pt)[#line(length: 18pt, stroke: (paint: rust, thickness: 1.4pt, dash: "dashed"))] #h(4pt) *Adoptive parent* connector\\
      #v(3pt)
      #box(fill: navy, inset: (x: 4pt, y: 1.5pt), radius: 2pt)[#text(size: 6.2pt, weight: "bold", fill: white)[Bio]] #h(4pt) Full source-cited biography in Section~4
    ],
    [
      *Era:* #h(3pt) #box(width: 7pt, height: 7pt, radius: 4pt, fill: rgb("#8B3A2B")) #h(2pt) Founders · #box(width: 7pt, height: 7pt, radius: 4pt, fill: rgb("#C27D2C")) #h(2pt) Expansion · #box(width: 7pt, height: 7pt, radius: 4pt, fill: rgb("#2F6B6B")) #h(2pt) Settlement · #box(width: 7pt, height: 7pt, radius: 4pt, fill: rgb("#3A4F7A")) #h(2pt) Modern\\
      #v(3pt)
      *Route:* #h(3pt) #box(width: 7pt, height: 7pt, radius: 4pt, fill: navy) #h(3pt) Earliest home · #box(width: 7pt, height: 7pt, radius: 4pt, fill: rust) #h(3pt) Intermediate stop · #box(width: 7pt, height: 7pt, radius: 4pt, fill: rgb("#C24B1D")) #h(3pt) Final stop
    ]
  )
]
#v(9pt)
#rect(width: 100%, fill: rgb("#FAF8F4"), stroke: 0.45pt + rule, inset: 8.5pt)[
  #set par(justify: false, leading: 0.44em); #set text(size: 7.7pt, fill: ink, hyphenate: false)
  #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.08em)[FOUR WAYS TO EXPLORE THIS VOLUME]
  #v(4pt)
  #grid(columns: (1fr, 1fr), gutter: 12pt,
    [
      *1. Follow a Line:* Start with the 4-generation pedigree (Section~1), then jump directly to any *Bio* badge in Section~4.\\
      #v(3pt)
      *2. Trace the Geography:* Use the Migration Atlas and Regional Insets (Section~2) alongside the Community Portraits (Section~3).
    ],
    [
      *3. Check Stories vs. Records:* Compare oral family traditions against surviving probate, parish, and census records in Section~5.\\
      #v(3pt)
      *4. Continue the Research:* Use the Open Mysteries, Pronunciation Guide (Section~6), and Master Index (Section~7) for next steps.
    ]
  )
]
#v(1fr)
#line(length: 100%, stroke: 0.5pt + rule)
#v(4pt)
#[#set par(justify: false, leading: 0.40em); #set text(size: 7.0pt, fill: muted, hyphenate: false);
#grid(columns: (1.45fr, 1fr, 0.85fr), gutter: 10pt,
  [*Biographies Included*\\ {("All " + str(len(book["profiles"])) + " ancestors across " + str(len(book["branches"])) + " family branches (Section~4 & Master Index)") if len(book["profiles"]) > 8 else ", ".join(t_esc(pr["full_name"]) for pr in book["profiles"])}],
  [*Anchor Communities*\\ {", ".join(t_esc(ap["name"]) for ap in book["anchor_places"][:8]) + (f" & {len(book['anchor_places']) - 8} more" if len(book["anchor_places"]) > 8 else "")}],
  [*Compiled*\\ Kinloom Family Archive\\ December 2026],
)]
""")

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 2 — MULTI-GENERATION PEDIGREE & BRANCH OVERVIEW
    # ═══════════════════════════════════════════════════════════════════════════
    pfx = "ls_" if landscape else ""
    ped_rel = _rel(assets_dir / f"{pfx}pedigree.png")
    bio_quick_rows = [
        f'  [#link(<start-{pr["id"]}>)[*#text(fill: navy)[{t_esc(pr["full_name"])}]*]], [{t_esc(pr["span"])}], [{t_esc(pr["branch"])}], [{t_esc(pr["place_tagline"])}], [#align(right)[#link(<start-{pr["id"]}>)[#folio_range(<start-{pr["id"]}>, <end-{pr["id"]}>)]]],'
        for pr in book["profiles"]
    ]
    typ_parts.append(f"""
#pagebreak(weak: true)
#metadata("seg-pedigree") <seg-pedigree>
#place(top + left, hide(heading(level: 1)[1. Multi-Generation Pedigree & Branch Overview]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 1 · LINEAGE ORIENTATION]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Multi-Generation Pedigree & Branch Overview]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(6pt)
#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[
  #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: navy, tracking: 0.04em)[FOUR-GENERATION PEDIGREE · FOCAL PERSON: {t_esc(book["pedigree"]["focal_name"].upper())}]
  #v(3pt)
  #image("{ped_rel}", width: 100%)
]
#v(8pt)
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.08em)[BIOGRAPHIES IN THIS VOLUME]
#v(3pt)
#table(
  columns: (28%, 14%, 16%, 30%, 12%),
  stroke: (x: none, y: 0.4pt + rule),
  inset: (x, y) => (left: if x == 0 {{ 0pt }} else {{ 4pt }}, right: if x == 4 {{ 0pt }} else {{ 4pt }}, top: 3.5pt, bottom: 3.5pt),
  fill: (_, row) => if row == 0 {{ cream }} else {{ none }},
  [*Person*], [*Life Span*], [*Branch*], [*Key Places*], [#align(right)[*Pages*]],
{chr(10).join(bio_quick_rows)}
)
#place(bottom + right)[#metadata("seg-pedigree-end") <seg-pedigree-end>]
""")

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 3 — FAMILY MIGRATION ATLAS & PARALLEL HISTORICAL TIMELINE
    # ═══════════════════════════════════════════════════════════════════════════
    ov_rel = _rel(assets_dir / f"{pfx}atlas_overview.png")
    in_rel = _rel(assets_dir / f"{pfx}atlas_insets.png")
    ptl_rel = _rel(assets_dir / f"{pfx}parallel_timeline.png")
    top_hub_names = ", ".join(h["short_name"] for h in sorted(book["atlas"]["hubs"], key=lambda x: -(x["unique_people"] * 2 + x["event_count"]))[:5])
    atlas_deck = (
        f"Across {book['year_min']}–{book['year_max']}, documented family members moved across "
        f"{len(book['atlas']['hubs'])} mapped communities, anchoring multi-generation hubs in {top_hub_names}. "
        f"Color-coded migration arcs trace movement from earliest founders (terracotta) through expansion (ochre) and settlement (slate teal) to modern generations (navy)."
    )
    typ_parts.append(f"""
#pagebreak(weak: true)
#metadata("seg-atlas") <seg-atlas>
#place(top + left, hide(heading(level: 1)[2. Family Migration Atlas & Historical Timeline]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 2 · FAMILY MIGRATION ATLAS & CHRONOLOGY]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Family Migration Atlas & Parallel Historical Timeline]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(5pt)
#text(size: 8.3pt, style: "italic", fill: muted)[{t_esc(atlas_deck)}]
#v(6pt)
#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[
  #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: navy, tracking: 0.04em)[MULTI-GENERATION MIGRATION OVERVIEW ({book["year_min"]}–{book["year_max"]})]
  #v(3pt)
  #image("{ov_rel}", width: 100%)
]
#v(8pt)
#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[
  #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: navy, tracking: 0.04em)[PARALLEL FAMILY & HISTORICAL TIMELINE ({book["year_min"]}–{book["year_max"]})]
  #v(3pt)
  #image("{ptl_rel}", width: 100%)
]
#v(8pt)
""")
    top_hubs_tbl = sorted(book["atlas"]["hubs"], key=lambda x: -(x["unique_people"] * 2 + x["event_count"]))[:7]
    hub_rows = []
    for h in top_hubs_tbl:
        yr_s = f"{h['min_year']}–{h['max_year']}" if (h["min_year"] and h["max_year"] and h["min_year"] != h["max_year"]) else str(h["min_year"] or "—")
        hub_rows.append(f'  [*{t_esc(h["short_name"])}*], [{h["unique_people"]}], [{h["event_count"]}], [{yr_s}],')
    hubs_tbl_typ = f"""#block(breakable: false)[
  #text(font: ("Inter", "Noto Serif"), size: 6.9pt, weight: "bold", fill: rust, tracking: 0.08em)[PRINCIPAL FAMILY HUBS]
  #v(2.5pt)
  #[#set text(size: 7.1pt); #set par(justify: false)
  #table(
    columns: (42%, 18%, 18%, 22%),
    stroke: (x: none, y: 0.35pt + rule),
    inset: 2.8pt,
    fill: (_, row) => if row == 0 {{ cream }} else {{ none }},
    [*Place*], [*People*], [*Events*], [*Years*],
{chr(10).join(hub_rows)}
  )]
]"""
    insets_box = f"""#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[
  #text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: navy, tracking: 0.04em)[REGIONAL CLUSTER DETAIL INSETS]
  #v(3pt)
  #image("{in_rel}", width: 100%)
]"""
    if landscape:
        typ_parts.append(f"#grid(columns: (60%, 38%), gutter: 2%, [{insets_box}], [{hubs_tbl_typ}])\n#place(bottom + right)[#metadata(\"seg-atlas-end\") <seg-atlas-end>]\n")
    else:
        typ_parts.append(f"{insets_box}\n#v(6pt)\n{hubs_tbl_typ}\n#place(bottom + right)[#metadata(\"seg-atlas-end\") <seg-atlas-end>]\n")

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 4 — HOMESTEAD, PARISH & COMMUNITY PORTRAITS
    # ═══════════════════════════════════════════════════════════════════════════
    typ_parts.append("""
#pagebreak(weak: true)
#metadata("seg-places") <seg-places>
#place(top + left, hide(heading(level: 1)[3. Homestead, Parish & Community Portraits]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 3 · ANCHOR COMMUNITIES]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Homestead, Parish & Community Portraits]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(6pt)
""")
    for ap_idx, ap in enumerate(book["anchor_places"]):
        res_rows = []
        for r in ap["residents"][:(5 if landscape else 6)]:
            nm_cell = f'#link(<start-{r["id"]}>)[*#text(fill: navy)[{t_esc(r["name"])}]*]' if r["has_bio"] else t_esc(r["name"])
            pg_cell = f'#link(<start-{r["id"]}>)[#page_ref(<start-{r["id"]}>)]' if r["has_bio"] else "—"
            res_rows.append(f'  [{nm_cell}], [{t_esc(r["span"])}], [#align(right)[{pg_cell}]],')
        kd_lines = "\n".join(
            f'#grid(columns: (30pt, 1fr), gutter: 5pt, [*#text(fill: rust, size: 7.4pt)[{t_esc(kd["year"])}]*], [#set text(size: 7.4pt, hyphenate: false); #set par(justify: false, leading: 0.36em); {t_esc(kd["label"])}]) #v(1.2pt)'
            for kd in ap["key_dates"][:5]
        )
        roster_typ = (
            f'#text(font: ("Inter", "Noto Serif"), size: 6.8pt, weight: "bold", fill: rust, tracking: 0.06em)[FAMILY MEMBERS HERE]\n#v(2pt)\n'
            f'#table(columns: (1fr, auto, auto), stroke: (x: none, y: 0.35pt + rule), inset: (x: 2pt, y: 1.5pt),\n'
            f'  [#set text(size: 7.2pt); *Name*], [#set text(size: 7.2pt); *Span*], [#set text(size: 7.2pt); *Bio*],\n'
            + "\n".join(f'  [#set text(size: 7.2pt); {rr.strip()[1:-1]}' if False else rr for rr in res_rows)
            + "\n)"
        )
        # Apply uniform 7.2pt inside roster table
        extra_res = max(0, int(ap.get("total_residents") or len(ap["residents"])) - len(res_rows))
        extra_note = f'\n#v(1.5pt)#text(size: 6.5pt, style: "italic", fill: muted)[+{extra_res} other documented {("relative" if (len(ap["residents"]) - 6) == 1 else "relatives")}]' if extra_res > 0 else ""
        roster_typ = (
            f'#[#set text(size: 7.1pt, hyphenate: false); #set par(justify: false);\n'
            f'#text(font: ("Inter", "Noto Serif"), size: 6.7pt, weight: "bold", fill: rust, tracking: 0.06em)[FAMILY MEMBERS HERE]\n#v(2pt)\n'
            f'#table(columns: (1fr, auto, auto), stroke: (x: none, y: 0.35pt + rule), inset: (x: 2pt, y: 1.4pt),\n'
            + "\n".join(res_rows)
            + "\n)" + extra_note + "]"
        )
        dates_typ = (
            f'#text(font: ("Inter", "Noto Serif"), size: 6.8pt, weight: "bold", fill: rust, tracking: 0.06em)[KEY DATES]\n#v(2pt)\n{kd_lines}'
        )
        fig_typ = ""
        if ap.get("figure"):
            pf_path = assets_dir / f"place_{ap['id']}.jpg"
            if pf_path.exists():
                if landscape:
                    fig_typ = _plate_mount(pf_path, ap_idx + 1, ap["figure"], slot_w_pt=195.0, compact=True, opener_tl=False)
                else:
                    fig_typ = _plate_mount(pf_path, ap_idx + 1, ap["figure"], slot_w_pt=205.0, compact=True, opener_tl=False)

        hdr_meta = " · ".join(x for x in [ap["region"], ap["era"], ap["coords"]] if x)
        if landscape:
            if fig_typ:
                body_ap = f'#text(size: 7.8pt)[{bringhurst_typst(ap["overview"])}] #v(4pt) #grid(columns: (1.05fr, 1.05fr, 0.95fr), gutter: 10pt, [{fig_typ}], [{roster_typ}], [{dates_typ}])'
            else:
                body_ap = f'#grid(columns: (1.1fr, 1.0fr, 1.0fr), gutter: 12pt, [#text(size: 8.2pt)[{bringhurst_typst(ap["overview"])}]], [{roster_typ}], [{dates_typ}])'
        else:
            if fig_typ:
                body_ap = f'#grid(columns: (1.15fr, 1fr), gutter: 14pt, [#text(size: 8.2pt)[{bringhurst_typst(ap["overview"])}] #v(6pt) {dates_typ}], [{fig_typ} #v(6pt) {roster_typ}])'
            else:
                body_ap = f'#text(size: 8.2pt)[{bringhurst_typst(ap["overview"])}] #v(5pt) #grid(columns: (1.1fr, 1fr), gutter: 14pt, [{roster_typ}], [{dates_typ}])'

        typ_parts.append(f"""
#block(breakable: false, width: 100%)[
  #metadata("{ap['id']}") <place-{ap['id']}>
  #rect(width: 100%, fill: cream, stroke: (left: 2.2pt + navy), inset: (x: 7pt, y: 4.5pt))[
    #text(size: 11.5pt, weight: "bold", fill: navy)[{t_esc(ap["name"])}] #h(6pt) #text(size: 7.6pt, style: "italic", fill: muted)[{t_esc(hdr_meta)}]
  ]
  #v(5pt)
  {body_ap}
]
#v(10pt)
""")
    typ_parts.append('#place(bottom + right)[#metadata("seg-places-end") <seg-places-end>]\n')

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 5 — FAMILY BIOGRAPHIES (Battle-Tested Engine!)
    # ═══════════════════════════════════════════════════════════════════════════
    typ_parts.append('#pagebreak(weak: true)\n#metadata("seg-bios") <seg-bios>\n#place(top + left, hide(heading(level: 1)[4. Family Biographies]))\n')
    def _emit_branch_sources(br_name: str, br_profs: list[dict]) -> str:
        _with_s = [bp for bp in br_profs if bp.get("sources")]
        if not _with_s:
            return ""
        _tot_s = sum(len(bp["sources"]) for bp in _with_s)
        _k_c = 3 if landscape else 2
        _chunks = []
        for bp in _with_s:
            _b_hdr = (
                f'#block(sticky: true, above: 5pt, below: 1.8pt)[#link(<start-{bp["id"]}>)[*#text(size: 6.8pt, fill: navy)[{t_esc(bp["full_name"])}]*] '
                f'#text(size: 6.1pt, fill: muted)[(#page_ref(<start-{bp["id"]}>))]'
                + (f' #text(size: 5.9pt, style: "italic", fill: muted)[· {t_esc(bp["proof_note"])}]' if bp.get("proof_note") else '')
                + ']'
            )
            _s_items = [
                f'#block(breakable: false, below: 1.2pt)[#text(font: ("Inter", "Noto Serif"), weight: "bold", fill: rust)[{s["num"]}.] {t_esc(s["citation"])} ('
                + (f'#link("{s["url"]}")[#text(fill: navy)[{t_esc(s["repository"])}]]' if s["url"].startswith(("http://", "https://")) else f'#text(fill: navy)[{t_esc(s["repository"])}]')
                + ')]'
                for s in bp["sources"]
            ]
            _chunks.append(_b_hdr + "\n" + "\n".join(_s_items))
        return (
            f'\n#pagebreak(weak: true)\n'
            f'#metadata("seg-src-{br_name.lower()}") <seg-src-{br_name.lower()}>\n'
            f'#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: rust, tracking: 0.1em)[{t_esc(br_name.upper())} BRANCH · SOURCES & CITATIONS ({_tot_s})]\n'
            f'#v(2pt)#line(length: 100%, stroke: 0.75pt + navy)#v(4pt)\n'
            f'#[#set text(size: 6.2pt, fill: ink, hyphenate: false); #set par(leading: 0.29em, justify: false); '
            f'#columns({_k_c}, gutter: 10pt)[{chr(10).join(_chunks)}]]\n'
        )

    _prev_branch = None
    _branch_profs_buf: list[dict] = []
    for p_idx, p in enumerate(book["profiles"]):
        if book.get("unabridged"):
            _cur_br = p["branch"]
            if _cur_br != _prev_branch:
                if _prev_branch is not None and _branch_profs_buf:
                    typ_parts.append(_emit_branch_sources(_prev_branch, _branch_profs_buf))
                    _branch_profs_buf = []
                _prev_branch = _cur_br
                _br_cnt = sum(1 for _x in book["profiles"] if _x["branch"] == _cur_br)
                if p_idx > 0:
                    typ_parts.append("#pagebreak(weak: true)\n")
                typ_parts.append(f"""
#place(top + left, hide(heading(level: 2)[{_cur_br} Branch ({_br_cnt} Biographies)]))
#v(1.2in)
#align(center)[
  #text(font: ("Inter", "Noto Serif"), size: 8.5pt, weight: "bold", fill: rust, tracking: 0.09em)[FAMILY BRANCH SECTION]
  #v(8pt)
  #text(size: 26pt, weight: "bold", fill: navy)[{t_esc(_cur_br)} Branch]
  #v(6pt)
  #line(length: 42%, stroke: 1.2pt + rust)
  #v(8pt)
  #text(size: 10pt, style: "italic", fill: muted)[{_br_cnt} unabridged, source-cited family biographies in chronological order]
]
#v(18pt)
#metadata("seg-br-{_cur_br.lower()}") <seg-br-{_cur_br.lower()}>
#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 10pt)[
  #set text(size: 7.4pt, fill: ink, hyphenate: false); #set par(justify: false, leading: 0.42em);
  #grid(columns: (1fr, 1fr), column-gutter: 18pt, row-gutter: 4.5pt,
    {", ".join(f"[#grid(columns: (1fr, auto), gutter: 6pt, [#link(<start-{_bp['id']}>)[*#text(fill: navy)[{t_esc(_bp['full_name'])}]*] #text(fill: muted)[({t_esc(_bp['span'])})]], [#align(right)[#page_ref(<start-{_bp['id']}>)]])]" for _bp in book["profiles"] if _bp["branch"] == _cur_br)}
  )
  #v(5pt)#line(length: 100%, stroke: 0.4pt + rule)#v(3pt)
  #align(right)[#link(<seg-src-{_cur_br.lower()}>)[#text(size: 7.0pt, style: "italic", fill: navy)[{t_esc(_cur_br)} Branch Sources & Citations (#page_ref(<seg-src-{_cur_br.lower()}>)) →]]]
]
#pagebreak(weak: true)
""")
        pid = p["id"]
        pac = p["pacing"]
        inc_tl, inc_kn, inc_mp = pac["include_timeline"], pac["include_kinship"], pac["include_map"]
        tl_rel = _rel(assets_dir / f"{pfx}tl_{pid}.png") if inc_tl else ""
        kn_rel = _rel(assets_dir / f"{pfx}kn_{pid}.png") if inc_kn else ""
        mp_rel = _rel(assets_dir / f"{pfx}map_{pid}.png") if inc_mp else ""

        stop_items = [
            f"*{st['num']}.* {t_esc(st['place_short'])}" + (f" ({min(st['years'])})" if st["years"] else "")
            for st in p["route_stops"]
        ]
        stop_legend = " · ".join(stop_items)

        tl_panel = f'#block(breakable: false, width: 100%)[#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: navy, tracking: 0.04em)[LIFE TIMELINE · {t_esc(p["full_name"].upper())} ({t_esc(p["span"])})]#v(3pt)#image("{tl_rel}", width: 100%)]]' if inc_tl else ""
        kn_panel = f'#block(breakable: false, width: 100%)[#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: navy, tracking: 0.04em)[IMMEDIATE FAMILY · {" · ".join(x for x in [(plural(len(p["parents"]), "PARENT").upper() if p["parents"] else ""), (plural(len(p["spouses"]), "SPOUSE").upper() if p["spouses"] else ""), (plural(len(p["children"]), "CHILD", "CHILDREN").upper() if p["children"] else "")] if x)}]#v(3pt)#image("{kn_rel}", width: 100%)]]' if inc_kn else ""
        mp_panel = f'#block(breakable: false, width: 100%)[#rect(width: 100%, fill: cream, stroke: 0.5pt + rule, inset: 5pt)[#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: navy, tracking: 0.04em)[DOCUMENTED ROUTE · {plural(len(p["route_stops"]), "STOP").upper()}]#v(3pt)#image("{mp_rel}", width: 100%)#v(2.5pt)#block(width: 100%)[#set text(size: 6.7pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.42em); {stop_legend}]]]' if inc_mp else ""

        if p_idx > 0:
            _prev_p = book["profiles"][p_idx - 1]
            _same_br = (_prev_p["branch"] == p["branch"])
            if book.get("unabridged") and _same_br:
                typ_parts.append('#v(14pt)#align(center)[#text(fill: rust, size: 9.5pt)[✦ #h(12pt) ✦ #h(12pt) ✦]]#v(14pt)\n')
            else:
                typ_parts.append("#pagebreak(weak: true)\n")
        typ_parts.append(f"""
#block(breakable: false, sticky: true, width: 100%)[
#place(top + left, hide(heading(level: 2)[{t_esc(p["full_name"])} ({t_esc(p["span"])})]))
#metadata("{pid}") <start-{pid}>
#text(font: ("Inter", "Noto Serif"), size: 6.8pt, weight: "bold", fill: rust, tracking: 0.1em)[{t_esc(p["branch"].upper())} BRANCH · {t_esc(p["place_tagline"].upper())}]
#v(2pt)
#text(size: 17pt, weight: "bold", fill: navy)[{t_esc(p["full_name"])}] #h(6pt) #text(size: 9.5pt, fill: muted)[({t_esc(p["span"])}{(f" · {t_esc(p['age_label'])}" if p["age_label"] != "age unrecorded" else "")})]
#v(1.5pt)
#text(size: 7.8pt, style: "italic", fill: muted)[{t_esc(p["lineage_epigraph"])}]
#v(3pt)
#line(length: 100%, stroke: 0.9pt + navy)
#v(4pt)
#rect(width: 100%, fill: cream, stroke: (left: 2.2pt + rust), inset: 5pt)[
  #set text(size: 7.9pt)
  *Born:* {t_esc(p["birth_display"])} #h(9pt) *Died:* {t_esc(p["death_display"])} #h(9pt) *Events:* {len(p["events"])}{(f" #h(9pt) *Sources:* {len(p['sources'])}" if len(p["sources"]) else "")}{(f" #h(9pt) *Documents:* {len(p['plates'])}" if len(p["plates"]) else "")}
  \\ #v(2pt)#text(style: "italic", fill: muted)[{bringhurst_typst(p["lead_summary"])}]
]
]
#v(6pt)
""")
        if inc_tl:
            typ_parts.append(f"{tl_panel}\n#v(6pt)\n")

        ch_plates: dict[int, list[tuple[int, dict]]] = defaultdict(list)
        for idx_pl, pl_obj in enumerate(p["plates"], 1):
            ci_t = pl_obj.get("chapter_index")
            if ci_t is not None and 0 <= ci_t < len(p["chapters"]):
                ch_plates[ci_t].append((idx_pl, pl_obj))

        is_compact = (not inc_tl) and (not inc_mp) and (not inc_kn)
        rail_w_pt = 360.0 if landscape else 204.0
        disp_fig = 0
        sources_rendered = False

        # Single-chapter Landscape monograph (e.g., Ila Smith)
        if landscape and len(p["chapters"]) == 1 and ch_plates.get(0):
            ch = p["chapters"][0]
            idx_p, pl_obj = ch_plates[0][0]
            disp_fig += 1
            cite_str = format_cite_ranges(ch["cite_nums"])
            cite_sup = f"#super(text(fill: rust, size: 6.4pt)[{t_esc(cite_str)}])" if cite_str else ""
            ch_prose = f'#block(sticky: true)[#set text(hyphenate: false); #set par(justify: false); #text(font: ("Inter", "Noto Serif"), size: 7.7pt, weight: "bold", fill: rust, tracking: 0.06em)[{t_esc(ch["heading"].upper())}]]\n#v(2.5pt)\n{bringhurst_typst(ch["prose"])}{cite_sup}'
            src_lines_sm = [
                f'#text(font: ("Inter", "Noto Serif"), weight: "bold", fill: rust)[{s["num"]}.] {t_esc(s["citation"])} ('
                + (f'#link("{s["url"]}")[#text(fill: navy)[{t_esc(s["repository"])}]]' if s["url"].startswith(("http://", "https://")) else f'#text(fill: navy)[{t_esc(s["repository"])}]')
                + ')'
                for s in p["sources"]
            ]
            src_block_sm = (
                f'#v(7pt)\n#line(length: 100%, stroke: 0.6pt + rule)\n#v(3pt)\n'
                f'#text(font: ("Inter", "Noto Serif"), size: 7.1pt, weight: "bold", fill: navy, tracking: 0.08em)[SOURCES ({len(p["sources"])})]\n#v(3pt)\n'
                f'#[#set text(size: 5.8pt, fill: ink, hyphenate: false); #set par(leading: 0.32em, justify: false); '
                + (chr(10) + "#v(1pt)" + chr(10)).join(src_lines_sm)
                + f'\n#v(5pt)\n#block(width: 100%, fill: cream, inset: 4.5pt, stroke: 0.45pt + rule, breakable: false)[#set text(size: 6.4pt, style: "italic", fill: muted); *Research Note:* {t_esc(p["proof_note"])}]]'
            )
            pm = _plate_mount(assets_dir / f"plate_{pid}_{idx_p}.jpg", disp_fig, pl_obj, slot_w_pt=285.0, is_gallery=True)
            typ_parts.append(f'#grid(columns: (52%, 46%), gutter: 2%, [#set text(size: {body_pt}); {ch_prose}\n{src_block_sm}], [{pm}])\n')
            sources_rendered = True
        else:
            ci = 0
            n_ch_tot = len(p["chapters"])
            while ci < n_ch_tot:
                ch = p["chapters"][ci]
                cite_str = format_cite_ranges(ch["cite_nums"])
                cite_sup = f"#super(text(fill: rust, size: 6.4pt)[{t_esc(cite_str)}])" if cite_str else ""
                ch_prose = f'#block(sticky: true)[#set text(hyphenate: false); #set par(justify: false); #text(font: ("Inter", "Noto Serif"), size: 7.6pt, weight: "bold", fill: rust, tracking: 0.06em)[{t_esc(ch["heading"].upper())}]]\n#v(2.5pt)\n{bringhurst_typst(ch["prose"])}{cite_sup}'
                assigned = ch_plates.get(ci, [])

                can_pair_ls = (
                    landscape
                    and (ci + 1 < n_ch_tot)
                    and not (ci == 0 and inc_tl)
                    and not (inc_mp and pac["map_after_chapter"] == ci)
                    and not (inc_kn and pac["kinship_after_chapter"] == ci)
                    and (bool(assigned) or bool(ch_plates.get(ci + 1, [])))
                )
                if can_pair_ls:
                    ch2 = p["chapters"][ci + 1]
                    cite_str2 = format_cite_ranges(ch2["cite_nums"])
                    cite_sup2 = f"#super(text(fill: rust, size: 6.4pt)[{t_esc(cite_str2)}])" if cite_str2 else ""
                    ch_prose2 = f'#block(sticky: true)[#set text(hyphenate: false); #set par(justify: false); #text(font: ("Inter", "Noto Serif"), size: 7.6pt, weight: "bold", fill: rust, tracking: 0.06em)[{t_esc(ch2["heading"].upper())}]]\n#v(2.5pt)\n{bringhurst_typst(ch2["prose"])}{cite_sup2}'
                    assigned2 = ch_plates.get(ci + 1, [])
                    paired = []
                    if assigned:
                        disp_fig += 1
                        paired.append((assigned[0][0], disp_fig, assigned[0][1]))
                    if assigned2:
                        disp_fig += 1
                        paired.append((assigned2[0][0], disp_fig, assigned2[0][1]))
                    if len(paired) == 2:
                        a1, a2 = float(paired[0][2].get("aspect") or 1.0), float(paired[1][2].get("aspect") or 1.0)
                        if a1 < 1.55 and a2 < 1.55:
                            pm1 = _plate_mount(assets_dir / f"plate_{pid}_{paired[0][0]}.jpg", paired[0][1], paired[0][2], slot_w_pt=188.0, compact=is_compact)
                            pm2 = _plate_mount(assets_dir / f"plate_{pid}_{paired[1][0]}.jpg", paired[1][1], paired[1][2], slot_w_pt=188.0, compact=is_compact)
                            right_cell = f'#grid(columns: (1fr, 1fr), gutter: 8pt, [{pm1}], [{pm2}])'
                        else:
                            pm1 = _plate_mount(assets_dir / f"plate_{pid}_{paired[0][0]}.jpg", paired[0][1], paired[0][2], slot_w_pt=375.0, compact=is_compact)
                            pm2 = _plate_mount(assets_dir / f"plate_{pid}_{paired[1][0]}.jpg", paired[1][1], paired[1][2], slot_w_pt=375.0, compact=is_compact)
                            right_cell = f'{pm1}\n#v(5pt)\n{pm2}'
                    else:
                        right_cell = _plate_mount(assets_dir / f"plate_{pid}_{paired[0][0]}.jpg", paired[0][1], paired[0][2], slot_w_pt=375.0, is_gallery=True, compact=is_compact)
                    typ_parts.append(f'#grid(columns: (44%, 54%), gutter: 2%, [#set text(size: {body_pt}); {ch_prose}\n#v(7pt)\n{ch_prose2}], [{right_cell}])\n#v(6pt)\n')
                    if inc_mp and pac["map_after_chapter"] == ci + 1:
                        typ_parts.append(f"{mp_panel}\n#v(4.5pt)\n")
                    if inc_kn and pac["kinship_after_chapter"] == ci + 1:
                        typ_parts.append(f"{kn_panel}\n#v(4.5pt)\n")
                    ci += 2
                    continue

                if assigned:
                    idx_p, pl_obj = assigned[0]
                    disp_fig += 1
                    _cap_l = (pl_obj.get("caption") or "").lower()
                    _is_dir = any(w in _cap_l for w in ("directory", "polk"))
                    if (not _is_dir) and (float(pl_obj.get("aspect") or 1.25) >= 1.50 or any(w in _cap_l for w in ("federal census", "special order", "state census"))):
                        fw_pt = 665.0 if landscape else 495.0
                        pm = _plate_mount(assets_dir / f"plate_{pid}_{idx_p}.jpg", disp_fig, pl_obj, slot_w_pt=fw_pt, is_gallery=True)
                        typ_parts.append(f'#block(width: 100%)[#set text(size: {body_pt}); {ch_prose}]\n#v(4pt)\n{pm}\n#v(6pt)\n')
                    else:
                        pm = _plate_mount(assets_dir / f"plate_{pid}_{idx_p}.jpg", disp_fig, pl_obj, slot_w_pt=rail_w_pt, compact=is_compact, opener_tl=(ci == 0 and inc_tl))
                        col_spec = "(48%, 50%)" if landscape else "(56%, 42%)"
                        gutter_spec = "2%"
                        _raw_paras = [pp_s.strip() for pp_s in (ch["prose"] or "").split("\n\n") if pp_s.strip()]
                        if book.get("unabridged") and len(_raw_paras) >= 2:
                            _ch_hd_blk = f'#block(sticky: true)[#set text(hyphenate: false); #set par(justify: false); #text(font: ("Inter", "Noto Serif"), size: 7.6pt, weight: "bold", fill: rust, tracking: 0.06em)[{t_esc(ch["heading"].upper())}]]\n#v(2.5pt)\n'
                            _p1_txt = f'{_ch_hd_blk}{bringhurst_typst(_raw_paras[0])}'
                            _rest_txt = "\n\n".join(bringhurst_typst(_rp) for _rp in _raw_paras[1:]) + cite_sup
                            typ_parts.append(f'#grid(columns: {col_spec}, gutter: {gutter_spec}, [#set text(size: {body_pt}); {_p1_txt}], [{pm}])\n#v(3pt)\n#block(width: 100%)[#set text(size: {body_pt}); {_rest_txt}]\n#v(5.5pt)\n')
                        else:
                            typ_parts.append(f'#grid(columns: {col_spec}, gutter: {gutter_spec}, [#set text(size: {body_pt}); {ch_prose}], [{pm}])\n#v({("3pt" if is_compact else ("4.5pt" if landscape else "5.5pt"))})\n')
                elif not p["plates"] and ci == 0:
                    col_spec = "(62%, 36%)" if landscape else "(292pt, 1fr)"
                    gutter_spec = "2%" if landscape else "14pt"
                    typ_parts.append(f'#grid(columns: {col_spec}, gutter: {gutter_spec}, [#set text(size: {body_pt}); {ch_prose}], [#block(width: 100%, fill: cream, inset: 7pt, stroke: 0.5pt + rule)[#set text(size: 7.2pt, style: "italic", fill: muted); *Note:* No surviving photographs or original records have been located yet for this chapter.]])\n#v(7pt)\n')
                else:
                    xref = ch.get("plate_xref")
                    if xref:
                        xref_box = (
                            f'#v(3pt)#block(width: 100%, fill: cream, stroke: (left: 1.8pt + navy), inset: 4.5pt, breakable: false)'
                            f'[#set text(size: 7.4pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.42em); '
                            f'#link(<start-{xref["first_pid"]}>)[*#text(fill: navy)[Related document shown in full in {t_esc(xref["first_person"])} (#page_ref(<start-{xref["first_pid"]}>))]*] · _{t_esc(xref["caption"])}_]'
                        )
                        typ_parts.append(f'#block(width: {("68%" if landscape else "100%")})[#set text(size: {body_pt}); {ch_prose}\n{xref_box}]\n#v({("3pt" if is_compact else "7pt")})\n')
                    else:
                        typ_parts.append(f'#block(width: {("68%" if landscape else "100%")})[#set text(size: {body_pt}); {ch_prose}]\n#v({("3pt" if is_compact else "7pt")})\n')

                if inc_mp and pac["map_after_chapter"] == ci:
                    typ_parts.append(f"{mp_panel}\n#v(4.5pt)\n")
                if inc_kn and pac["kinship_after_chapter"] == ci:
                    typ_parts.append(f"{kn_panel}\n#v(4.5pt)\n")
                ci += 1

        if book.get("unabridged"):
            _branch_profs_buf.append(p)
            if not sources_rendered:
                if p["sources"]:
                    typ_parts.append(
                        f'#block(width: 100%, fill: cream, inset: 4.0pt, stroke: 0.45pt + rule, breakable: false)'
                        f'[#set text(size: 6.8pt, style: "italic", fill: muted); '
                        f'#link(<seg-src-{p["branch"].lower()}>)[*#text(fill: navy)[Sources ({len(p["sources"])})]* — see {t_esc(p["branch"])} Branch Sources & Citations (#page_ref(<seg-src-{p["branch"].lower()}>))] · {t_esc(p["proof_note"])}]\n'
                    )
                else:
                    typ_parts.append(f'#block(width: 100%, fill: cream, inset: 4.0pt, stroke: 0.45pt + rule, breakable: false)[#set text(size: 6.5pt, style: "italic", fill: muted); *Research Note:* {t_esc(p["proof_note"])}]\n')
            sources_rendered = True
        if not sources_rendered:
            src_lines = [
                f'#block(breakable: false, below: {("1.3pt" if book.get("unabridged") else "3.2pt")})[#text(font: ("Inter", "Noto Serif"), weight: "bold", fill: rust)[{s["num"]}.] {t_esc(s["citation"])} ('
                + (f'#link("{s["url"]}")[#text(fill: navy)[{t_esc(s["repository"])}]]' if s["url"].startswith(("http://", "https://")) else f'#text(fill: navy)[{t_esc(s["repository"])}]')
                + ')]'
                for s in p["sources"]
            ]
            if len(src_lines) == 0:
                typ_parts.append(f'#block(width: 100%, fill: cream, inset: 4.5pt, stroke: 0.45pt + rule, breakable: false)[#set text(size: 6.5pt, style: "italic", fill: muted); *Research Note:* {t_esc(p["proof_note"])}]\n')
            else:
                typ_parts.append(
                    f'#block(sticky: true)[#line(length: 100%, stroke: 0.6pt + rule)#v(2pt)'
                    f'#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: navy, tracking: 0.08em)[SOURCES ({len(p["sources"])})]'
                    f' #h(6pt) #text(size: 6.3pt, style: "italic", fill: muted)[· {t_esc(p["proof_note"])}]#v(2pt)]\n'
                )
            if len(src_lines) == 0:
                pass
            else:
                k_c = 3 if landscape else 2
                sz_s = "5.3pt" if (len(src_lines) >= 16 or book.get("unabridged")) else "5.85pt"
                typ_parts.append(
                    f'#[#set text(size: {sz_s}, fill: ink, hyphenate: false); #set par(leading: 0.29em, justify: false); '
                    f'#columns({k_c}, gutter: 10pt)[{chr(10).join(src_lines)}]]\n'
                )
        typ_parts.append(f'#place(bottom + right)[#metadata("{pid}") <end-{pid}>]\n')
    if book.get("unabridged") and _prev_branch is not None and _branch_profs_buf:
        typ_parts.append(_emit_branch_sources(_prev_branch, _branch_profs_buf))
    typ_parts.append('#place(bottom + right)[#metadata("seg-bios-end") <seg-bios-end>]\n')

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 6 — HEIRLOOM & PORTRAIT GALLERY + FAMILY LORE VS. SURVIVING RECORDS
    # ═══════════════════════════════════════════════════════════════════════════
    typ_parts.append("""
#pagebreak(weak: true)
#metadata("seg-gallery") <seg-gallery>
#place(top + left, hide(heading(level: 1)[5. Heirloom Gallery & Family Lore vs. Records]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 5 · PHOTOGRAPHS, HEIRLOOMS & ORAL TRADITIONS]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Heirloom & Portrait Gallery]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(6pt)
""")
    if book["gallery"]:
        g_cols = 3 if landscape else 2
        g_slot = ((715.0 if landscape else 510.0) - 10.0 * (g_cols - 1)) / g_cols
        g_cells = []
        for g_i, gm in enumerate(book["gallery"], 1):
            gp = assets_dir / f"gallery_{g_i}.jpg"
            if gp.exists():
                g_cells.append(_plate_mount(gp, g_i, gm, slot_w_pt=g_slot, is_gallery=False, compact=True))
        if g_cells:
            typ_parts.append(f'#grid(columns: ({", ".join(["1fr"] * g_cols)}), gutter: 10pt, {", ".join(f"[{c}]" for c in g_cells)})\n#v(10pt)\n')

    if book["lore_vs_records"]:
        typ_parts.append("""
#pagebreak(weak: true)
#block(sticky: true)[#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.1em)[FAMILY LORE VS. SURVIVING RECORDS]]
#v(4pt)
""")
        for lr in book["lore_vs_records"]:
            typ_parts.append(f"""
#block(breakable: false, width: 100%, stroke: 0.5pt + rule, radius: 2pt, clip: true)[
  #block(width: 100%, fill: cream, inset: (x: 8pt, y: 4.5pt))[
    #text(size: 8.8pt, weight: "bold", fill: navy)[{t_esc(lr["title"])}]
  ]
  #grid(columns: (1fr, 1fr), gutter: 0pt,
    block(width: 100%, fill: rgb("#FCF9F5"), inset: 7pt, stroke: (right: 0.45pt + rule))[
      #text(font: ("Inter", "Noto Serif"), size: 6.4pt, weight: "bold", fill: rust, tracking: 0.07em)[ALTERNATE ACCOUNTS & REGISTER READINGS]
      #v(2pt)
      #text(size: 7.9pt)[{bringhurst_typst(lr["lore"])}]
    ],
    block(width: 100%, fill: rgb("#F7F9FA"), inset: 7pt)[
      #text(font: ("Inter", "Noto Serif"), size: 6.4pt, weight: "bold", fill: navy, tracking: 0.07em)[WHAT THE SURVIVING RECORDS SHOW]
      #v(2pt)
      #text(size: 7.9pt)[{bringhurst_typst(lr["record"])}]
    ]
  )
]
#v(7pt)
""")
    typ_parts.append('#place(bottom + right)[#metadata("seg-gallery-end") <seg-gallery-end>]\n')

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 7 — OPEN MYSTERIES & NAMES / PRONUNCIATION GUIDE
    # ═══════════════════════════════════════════════════════════════════════════
    typ_parts.append("""
#pagebreak(weak: true)
#metadata("seg-research") <seg-research>
#place(top + left, hide(heading(level: 1)[6. Open Mysteries & Names Guide]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 6 · FUTURE RESEARCH & NAMING CONVENTIONS]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Open Mysteries & Next Leads]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(6pt)
""")
    if book["open_mysteries"]:
        m_cards = []
        for om in book["open_mysteries"]:
            nm_h = f'#link(<start-{om["id"]}>)[*#text(fill: navy)[{t_esc(om["name"])}]*]' if om["has_bio"] else f'*#text(fill: navy)[{t_esc(om["name"])}]*'
            m_cards.append(
                f'#block(breakable: false, width: 100%, fill: cream, stroke: (left: 2pt + rust), inset: 3.8pt)['
                f'{nm_h} #h(5pt) #text(size: 7.4pt, fill: muted)[({t_esc(om["span"])})]\\ '
                f'#v(2pt)#set text(size: 7.6pt); *What we know:* {bringhurst_typst(om["what_we_know"])}\\ '
                f'*Still open:* {bringhurst_typst(om["unknown"])}\\ '
                f'*Where to look next:* _{bringhurst_typst(om["next_lead"])}_]'
            )
        m_cols = 2 if landscape else 1
        typ_parts.append(f'#grid(columns: ({", ".join(["1fr"] * m_cols)}), gutter: 5.5pt, {", ".join(f"[{c}]" for c in m_cards)})\n#v(6pt)\n')

    # Segment 7b: Names, Patronymics & Pronunciation Guide
    ng = book["name_guide"]
    typ_parts.append(f"""
#pagebreak()
#block(sticky: true)[#text(size: 14pt, weight: "bold", fill: navy)[{("Names, Patronymics & Pronunciation Guide" if ng["has_nordic"] else "Names & Pronunciation Guide")}]]
#v(2pt)
#line(length: 100%, stroke: 0.7pt + navy)
#v(5pt)
""")
    if ng["has_nordic"]:
        typ_parts.append("""
#rect(width: 100%, fill: cream, stroke: 0.45pt + rule, inset: 7pt)[
  #set text(size: 7.8pt)
  *Understanding Nordic Names in This Book:* Early Finnish and Swedish parish registers used a three-part naming system: a given name, a *patronymic* derived from the father's first name (*-sson* for son, *-dotter* for daughter, e.g., *Anna Pehrsdotter* = Anna, daughter of Pehr), and a *homestead or farm name* tied to the farm where the family lived rather than inherited permanently. When emigrants settled in America, many shortened or anglicized their patronymics and farm surnames. In Ostrobothnian Finland-Swedish pronunciation, consonant clusters like _/rs/_ remain alveolar (not retroflex) and Stockholm tonal pitch accents are omitted. Common parish shorthand includes *Änkan* (widow), *H.* (_Hustru_, wife), *F.d. B.* (former farmer), and *d.y.* (the younger).
]
#v(6pt)
""")
    pron_typ = ""
    has_any_notes = False
    if ng["pronunciations"]:
        has_any_notes = any(bool((pr_e.get("note") or "").strip()) for pr_e in ng["pronunciations"][:18])
        p_rows = []
        for pr_e in ng["pronunciations"][:18]:
            ipa_cell = f'#text(font: "DejaVu Sans", size: 7.0pt, fill: navy)[{t_esc(pr_e["ipa"])}]' if pr_e["ipa"] else "—"
            if has_any_notes:
                p_rows.append(
                    f'  [*#text(size: 7.2pt)[{t_esc(pr_e["entry"])}]*], [#text(size: 7.1pt)[{t_esc(pr_e["phonetic"])}]], [{ipa_cell}], [#text(size: 6.9pt, fill: muted)[{t_esc(pr_e["note"])}]],'
                )
            else:
                p_rows.append(
                    f'  [*#text(size: 7.2pt)[{t_esc(pr_e["entry"])}]*], [#text(size: 7.1pt)[{t_esc(pr_e["phonetic"])}]], [{ipa_cell}],'
                )
        cols_p = "(19%, 20%, 19%, 42%)" if has_any_notes else "(36%, 32%, 32%)"
        hdr_p = "table.header([*Name / Place*], [*Spoken Guide*], [*IPA*], [*Notes*])," if has_any_notes else "table.header([*Name / Place*], [*Spoken Guide*], [*IPA*]),"
        pron_typ = f"""#[#set par(justify: false, leading: 0.36em); #set text(hyphenate: false)
#table(
  columns: {cols_p},
  stroke: (x: none, y: 0.35pt + rule),
  inset: 2.3pt,
  fill: (_, row) => if row == 0 {{ cream }} else {{ none }},
  {hdr_p}
{chr(10).join(p_rows)}
)]"""
    shift_typ = ""
    if ng["surname_shifts"]:
        s_rows = [
            f'  [*#text(size: 7.2pt)[{t_esc(ss["person"])}]*], [#text(size: 7.1pt, fill: muted)[{t_esc(ss["span"])}]], [#text(size: 7.2pt)[{t_esc(ss["recorded_as"])}]],'
            for ss in ng["surname_shifts"][:10]
        ]
        shift_typ = f"""#[#set par(justify: false, leading: 0.36em); #set text(hyphenate: false)
#pagebreak()
#block(sticky: true)[#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: rust, tracking: 0.08em)[RECORDED NAME VARIATIONS & SPELLING SHIFTS]]
#v(2.5pt)
#table(
  columns: (30%, 22%, 48%),
  stroke: (x: none, y: 0.35pt + rule),
  inset: (x: 3pt, y: 2pt),
  fill: (_, row) => if row == 0 {{ cream }} else {{ none }},
  table.header([*Name in This Book*], [*Span*], [*Also Recorded As*]),
{chr(10).join(s_rows)}
)
#v(6pt)
#rect(width: 100%, fill: cream, stroke: 0.45pt + rule, inset: 6pt)[
  #set text(size: 7.2pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.42em)
  *Common Nordic Parish Register Shorthand:* *B.s.* (_bondeson_, farmer's son) · *B.d.* (_bondedotter_, farmer's daughter) · *F.d. B.* (_före detta bonde_, former farmer) · *Statdräng* (contract farm laborer) · *Änkan* (widow) · *H.* (_Hustru_, wife) · *d.y.* (_den yngre_, the younger) · *d.ä.* (_den äldre_, the elder).
]]"""
    if landscape and pron_typ and shift_typ and not has_any_notes:
        typ_parts.append(f"#grid(columns: (48%, 50%), gutter: 2%, [{pron_typ}], [{shift_typ}])\n")
    else:
        if pron_typ:
            typ_parts.append(pron_typ + "\n#v(5pt)\n")
        if shift_typ:
            typ_parts.append(shift_typ + "\n")
    typ_parts.append('#place(bottom + right)[#metadata("seg-research-end") <seg-research-end>]\n')

    # ═══════════════════════════════════════════════════════════════════════════
    # SEGMENT 8 — MASTER INDEX OF PERSONS & PLACES + ARCHIVE DIRECTORY
    # ═══════════════════════════════════════════════════════════════════════════
    idx_cols = 3 if landscape else 2
    name_lines = [
        f'{t_esc(ent["display"])} — ' + ", ".join(
            f'*#link(<start-{mp}>)[#folio_num(<start-{mp}>, <end-{mp}>)]*' if mp == ent["primary_pid"]
            else f'#link(<start-{mp}>)[#folio_num(<start-{mp}>, <end-{mp}>)]'
            for mp in ent["mentioned_in"]
        )
        for ent in book["name_index"]
    ]
    place_lines = [
        f'{t_esc(ent["display"])} — pp.~ ' + ", ".join(f'#link(<start-{mp}>)[#folio_num(<start-{mp}>, <end-{mp}>)]' for mp in ent["pids"])
        for ent in book["place_index"]
    ]
    repo_lines = [f'*{t_esc(r["name"])}* ({r["count"]})' for r in book["repositories"]]

    n_col_items = "\n".join(f'#block(breakable: false, below: 1.9pt)[{ln}]' for ln in name_lines)
    p_col_items = "\n".join(f'#block(breakable: false, below: 1.9pt)[{ln}]' for ln in place_lines)

    typ_parts.append(f"""
#pagebreak(weak: true)
#metadata("seg-index") <seg-index>
#place(top + left, hide(heading(level: 1)[7. Master Index of Persons & Places]))
#text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.12em)[SECTION 7 · CUMULATIVE REFERENCE]
#v(2pt)
#text(size: 16pt, weight: "bold", fill: navy)[Master Index of Persons & Places]
#v(2pt)
#line(length: 100%, stroke: 0.85pt + navy)
#v(6pt)
#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: rust, tracking: 0.08em)[PERSONAL NAMES ({len(book["name_index"])})] #h(6pt) #text(size: 6.2pt, style: "italic", fill: muted)[· Bold page ranges mark primary biographies; living relatives are masked as Living]
#v(3pt)
#[#set text(size: 5.9pt, hyphenate: false); #set par(leading: 0.28em, justify: false); #columns({idx_cols}, gutter: 7pt)[{n_col_items}]]
#v(6pt)
#block(sticky: true)[#text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: rust, tracking: 0.08em)[HISTORICAL PLACES ({len(book["place_index"])})]]
#v(3pt)
#[#set text(size: 5.9pt, hyphenate: false); #set par(leading: 0.28em, justify: false); #columns({idx_cols}, gutter: 7pt)[{p_col_items}]]
#v(3.5pt)
#v(4pt)
#block(breakable: false, width: 100%)[
  #rect(width: 100%, fill: cream, stroke: 0.45pt + rule, inset: 7pt)[
    #set text(size: 6.9pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.46em)
    *Principal Archives & Repositories ({book["stats"]["total_sources"]} Cited Sources):* {" · ".join(repo_lines)}
  ]
]
#v(24pt)
#align(center)[
  #block(breakable: false, width: 78%, fill: cream, stroke: 0.6pt + rule, inset: 14pt)[
    #text(font: ("Inter", "Noto Serif"), size: 7.0pt, weight: "bold", fill: rust, tracking: 0.14em)[COLOPHON & EDITION NOTE]
    #v(4pt)
    #text(size: 11pt, weight: "bold", fill: navy)[{t_esc(book["title"])}]
    #v(3pt)
    #set text(size: 7.8pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.46em)
    Prepared from the Kinloom family archive ({book["year_min"]}–{book["year_max"]}) across {book["stats"]["total_people"]} relatives, {book["stats"]["total_places"]} places, and {book["stats"]["total_sources"]} cited primary sources. All living relatives are strictly masked as *Living* to protect family privacy. Set in Noto Serif, Inter, and DejaVu Sans (full Unicode IPA phonetics).
    #v(4pt)
    #text(size: 7.2pt, style: "italic")[{t_esc(edition_lbl)} · Compiled December 2026]
  ]
]
#place(bottom + right)[#metadata("seg-index-end") <seg-index-end>]
""")

    # Compile first pass to check even imposition; append balanced Colophon page if odd!
    typ_path = work_dir / f"book_{ed_key}.typ"
    typ_src = "\n".join(typ_parts)
    typ_path.write_text(typ_src, encoding="utf-8")
    pdf_bytes = typst.compile(str(typ_path))
    out_pdf.write_bytes(pdf_bytes)

    r_check = PdfReader(str(out_pdf))
    if len(r_check.pages) % 2 == 1:
        colophon = f"""
#page(header: none, footer: none)[
#v(1fr)
#align(center)[
  #block(width: 74%, fill: cream, stroke: 0.6pt + rule, inset: 18pt)[
    #text(font: ("Inter", "Noto Serif"), size: 7.2pt, weight: "bold", fill: rust, tracking: 0.14em)[COLOPHON & EDITION NOTE]
    #v(6pt)
    #text(size: 12pt, weight: "bold", fill: navy)[{t_esc(book["title"])}]
    #v(4pt)
    #set text(size: 8.1pt, fill: muted, hyphenate: false); #set par(justify: false, leading: 0.48em)
    Prepared from the Kinloom family archive ({book["year_min"]}–{book["year_max"]}) across {book["stats"]["total_people"]} relatives, {book["stats"]["total_places"]} places, and {book["stats"]["total_sources"]} cited primary sources. All living relatives are strictly masked as *Living* to protect family privacy. Set in Noto Serif, Inter, and DejaVu Sans (full Unicode IPA phonetics).
    #v(6pt)
    #text(size: 7.4pt, style: "italic")[{t_esc(edition_lbl)} · Compiled December 2026]
  ]
]
#v(1fr)
]
"""
        typ_path.write_text(typ_src + colophon, encoding="utf-8")
        out_pdf.write_bytes(typst.compile(str(typ_path)))

    # Set /PageMode /UseOutlines so PDF viewers open with clickable Bookmarks!
    r_fin = PdfReader(str(out_pdf))
    w_fin = PdfWriter()
    w_fin.append(r_fin)
    w_fin.page_mode = "/UseOutlines"
    with open(out_pdf, "wb") as f_out:
        w_fin.write(f_out)

    return {"plate_metrics": plate_metrics, "manifest_images": manifest_images}


def build_kindle_epub(book: dict, assets_dir: Path, work_dir: Path, out_epub: Path) -> None:
    """Build W3C EPUB 3.0 hardened Kindle edition containing ALL 8 segments + 100% 1-to-1 DPUB-ARIA footnotes."""
    epub_dir = work_dir / "epub_stage"
    if epub_dir.exists():
        shutil.rmtree(epub_dir)
    meta_dir = epub_dir / "META-INF"
    oebps = epub_dir / "OEBPS"
    img_dir = oebps / "images"
    for d in (meta_dir, oebps, img_dir):
        d.mkdir(parents=True, exist_ok=True)

    (epub_dir / "mimetype").write_text("application/epub+zip", encoding="utf-8")
    (meta_dir / "container.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        '  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n'
        '</container>\n',
        encoding="utf-8",
    )

    # 1600x2560 RGB JPEG KDP cover
    cov = Image.new("RGB", (1600, 2560), (247, 243, 233))
    draw = ImageDraw.Draw(cov)
    draw.rectangle([0, 0, 1600, 220], fill=(27, 42, 65))
    draw.rectangle([0, 220, 1600, 236], fill=(140, 56, 30))
    try:
        fk = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 34)
        ft = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", 84)
        fs = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 40)
    except Exception:
        fk = ft = fs = ImageFont.load_default()
    draw.text((110, 82), book["collection_label"], fill=(247, 243, 233), font=fk)
    for idx_t, line_t in enumerate(book["title"].split(" Family ")):
        txt_l = line_t + (" Family" if idx_t == 0 and " Family " in book["title"] else "")
        draw.text((110, 320 + idx_t * 115), txt_l, fill=(27, 42, 65), font=ft)
    draw.text((110, 600), f"Complete Family History ({book['year_min']}–{book['year_max']})", fill=(140, 56, 30), font=fs)
    draw.text((110, 670), f"{book['stats']['total_people']} People · {book['stats']['total_places']} Places · {book['stats']['total_sources']} Sources", fill=(90, 83, 72), font=fs)
    ov_cov = assets_dir / "atlas_overview.png"
    if ov_cov.exists():
        with Image.open(ov_cov) as cim:
            cim = cim.convert("RGB")
            cim.thumbnail((1360, 1100), Image.Resampling.LANCZOS)
            px, py = (1600 - cim.width) // 2, 920
            draw.rectangle([px - 8, py - 8, px + cim.width + 8, py + cim.height + 8], outline=(200, 191, 168), width=4)
            cov.paste(cim, (px, py))
    cov.save(img_dir / "cover.jpg", format="JPEG", quality=88, optimize=True, progressive=False)

    css = """@charset "utf-8";
body { font-family: Georgia, "Noto Serif", serif; line-height: 1.5; margin: 0; padding: 0 0.5em; }
h1 { font-size: 1.48em; margin: 0.4em 0 0.2em 0; color: inherit; border-bottom: 1.5px solid currentColor; padding-bottom: 0.2em; }
h2 { font-size: 1.12em; margin: 1.1em 0 0.35em 0; color: #8C381E; }
.kicker { font-family: sans-serif; font-size: 0.72em; font-weight: bold; letter-spacing: 0.08em; color: #8C381E; text-transform: uppercase; margin: 0 0 0.3em 0; }
.epigraph { font-size: 0.92em; border-left: 3px solid #8C381E; padding: 0.4em 0.7em; margin: 0.5em 0 0.9em 0; }
a.noteref { font-family: sans-serif; font-size: 0.72em; color: #8C381E; text-decoration: none; vertical-align: super; padding-left: 1px; }
sup.noteref-sep { font-family: sans-serif; font-size: 0.68em; color: #8C381E; }
a.backlink { text-decoration: none; color: #8C381E; padding-left: 0.3em; }
figure { margin: 0.9em 0; page-break-inside: avoid; break-inside: avoid; }
figure img { max-width: 100%; height: auto; display: block; border: 0.5px solid #B5ADA0; }
figcaption { font-size: 0.82em; font-style: italic; opacity: 0.80; margin-top: 0.3em; }
.sources-sec { border-top: 1px solid #B5ADA0; margin-top: 1.2em; padding-top: 0.6em; font-size: 0.84em; line-height: 1.38; }
aside.footnote { margin: 0 0 0.45em 0; padding-left: 1.4em; text-indent: -1.4em; }
.fn-num { font-weight: bold; color: #8C381E; }
.proof-note { font-size: 0.85em; font-style: italic; opacity: 0.80; border-top: 0.5px solid #B5ADA0; margin-top: 0.7em; padding-top: 0.45em; }
table { width: 100%; border-collapse: collapse; font-size: 0.86em; margin: 0.7em 0; }
th { text-align: left; padding: 0.35em; border-bottom: 1.5px solid currentColor; font-family: sans-serif; }
td { border-bottom: 0.5px solid #B5ADA0; padding: 0.35em; vertical-align: top; }
.callout { border-left: 3px solid #1B2A41; padding: 0.5em 0.8em; margin: 0.7em 0; }
@media (prefers-color-scheme: dark) {
  h2, .kicker, a.noteref, sup.noteref-sep, a.backlink, .fn-num { color: #E08B6B; }
  .epigraph { border-left-color: #E08B6B; }
}
"""
    (oebps / "style.css").write_text(css, encoding="utf-8")

    manifest_items = [("css_main", "style.css", "text/css", ""), ("cover_img", "images/cover.jpg", "image/jpeg", "cover-image")]
    spine_ids, nav_links = [], []
    added_imgs = set()

    def _add_img(src_p: Path, dst_name: str) -> str:
        if dst_name not in added_imgs:
            with Image.open(src_p) as im:
                im = im.convert("RGB")
                im.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
                im.save(img_dir / dst_name, format="JPEG", quality=86, optimize=True, progressive=False)
            manifest_items.append((f"img_{re.sub(r'[^a-z0-9_]', '_', dst_name.lower())}", f"images/{dst_name}", "image/jpeg", ""))
            added_imgs.add(dst_name)
        return f"images/{dst_name}"

    def _xhtml(title: str, body: str) -> str:
        return (
            '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
            '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">\n'
            f'<head><meta charset="UTF-8"/><title>{h_esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n'
            f'<body>\n{body}\n</body>\n</html>\n'
        )

    def _emit_ch(cid: str, fn: str, title: str, body: str):
        (oebps / fn).write_text(_xhtml(title, body), encoding="utf-8")
        manifest_items.append((cid, fn, "application/xhtml+xml", ""))
        spine_ids.append(cid)
        nav_links.append((fn, title))

    # Ch 00: Cover & Contents
    _emit_ch(
        "ch00_cover", "ch00_cover.xhtml", book["title"],
        f'<p class="kicker">{h_esc(book["collection_label"])} · E-Reader Edition</p>'
        f'<h1>{h_esc(book["title"])}</h1>'
        f'<div class="epigraph">{h_esc(book["subtitle"])}</div>'
        '<h2>Contents</h2><ul>'
        '<li><a href="ch01_pedigree.xhtml">1. Multi-Generation Pedigree &amp; Branch Overview</a></li>'
        '<li><a href="ch02_atlas.xhtml">2. Family Migration Atlas &amp; Parallel Historical Timeline</a></li>'
        '<li><a href="ch03_places.xhtml">3. Homestead, Parish &amp; Community Portraits</a></li>'
        '<li><a href="ch10_bio_01.xhtml">4. Family Biographies</a></li>'
        '<li><a href="ch80_gallery.xhtml">5. Heirloom Gallery &amp; Family Lore vs. Surviving Records</a></li>'
        '<li><a href="ch90_research.xhtml">6. Open Mysteries &amp; Names / Pronunciation Guide</a></li>'
        '<li><a href="ch99_index.xhtml">7. Master Index of Persons &amp; Places</a></li></ul>'
    )

    # Ch 01: Pedigree
    ped_img = _add_img(assets_dir / "pedigree.png", "pedigree.jpg")
    _emit_ch(
        "ch01_pedigree", "ch01_pedigree.xhtml", "1. Multi-Generation Pedigree & Branch Overview",
        f'<p class="kicker">Section~1 · Lineage Orientation</p><h1>Multi-Generation Pedigree &amp; Branch Overview</h1>'
        f'<figure><img src="{ped_img}" alt="Four-generation pedigree centered on {h_esc(book["pedigree"]["focal_name"])}"/>'
        f'<figcaption>Four-generation pedigree centered on {h_esc(book["pedigree"]["focal_name"])}. {("Living relatives are marked Living." if book["stats"]["living_relatives"] > 0 else "")}</figcaption></figure>'
    )

    # Ch 02: Migration Atlas & Parallel Timeline
    ov_i = _add_img(assets_dir / "atlas_overview.png", "atlas_overview.jpg")
    tl_i = _add_img(assets_dir / "parallel_timeline.png", "parallel_timeline.jpg")
    in_i = _add_img(assets_dir / "atlas_insets.png", "atlas_insets.jpg")
    _emit_ch(
        "ch02_atlas", "ch02_atlas.xhtml", "2. Family Migration Atlas & Historical Timeline",
        f'<p class="kicker">Section~2 · Migration Atlas</p><h1>Family Migration Atlas &amp; Parallel Historical Timeline</h1>'
        f'<figure><img src="{ov_i}" alt="Multi-generation family migration overview map"/><figcaption>Multi-Generation Migration Overview ({book["year_min"]}–{book["year_max"]})</figcaption></figure>'
        f'<figure><img src="{tl_i}" alt="Parallel family and historical timeline"/><figcaption>Parallel Family &amp; Historical Timeline ({book["year_min"]}–{book["year_max"]})</figcaption></figure>'
        f'<figure><img src="{in_i}" alt="Regional detail map insets"/><figcaption>Regional Cluster Detail Insets</figcaption></figure>'
    )

    # Ch 03: Anchor Places
    pl_parts = ['<p class="kicker">Section~3 · Anchor Communities</p><h1>Homestead, Parish &amp; Community Portraits</h1>']
    for ap in book["anchor_places"]:
        pl_parts.append(f'<h2>{h_esc(ap["full_name"])} ({h_esc(ap["era"])})</h2><p>{h_esc(ap["overview"])}</p>')
        pf = assets_dir / f"place_{ap['id']}.jpg"
        if pf.exists() and ap.get("figure"):
            pi_src = _add_img(pf, f"place_{ap['id']}.jpg")
            pl_parts.append(f'<figure><img src="{pi_src}" alt="{h_esc(ap["figure"]["caption"])}"/><figcaption>{h_esc(ap["figure"]["caption"])}</figcaption></figure>')
        if ap["residents"]:
            pl_parts.append('<p><strong>Family Members Here:</strong> ' + ", ".join(f'{h_esc(r["name"])} ({h_esc(r["span"])})' for r in ap["residents"][:8]) + '</p>')
    _emit_ch("ch03_places", "ch03_places.xhtml", "3. Homestead, Parish & Community Portraits", "\n".join(pl_parts))

    # Ch 10..15: Biographies
    pid_to_ch = {}
    for bi, p in enumerate(book["profiles"], 1):
        pid = p["id"]
        ch_fn = f"ch10_bio_{bi:02d}.xhtml"
        pid_to_ch[pid] = ch_fn
        pac = p["pacing"]
        parts = [
            f'<p class="kicker">{h_esc(p["branch"])} Branch · {h_esc(p["place_tagline"])}</p>',
            f'<h1>{h_esc(p["full_name"])} ({h_esc(p["span"])})</h1>',
            f'<div class="epigraph"><strong>Born:</strong> {h_esc(p["birth_display"])} · <strong>Died:</strong> {h_esc(p["death_display"])}' + (f' · {h_esc(p["age_label"])}' if p["age_label"] and "unrecorded" not in p["age_label"].lower() else "") + '</div>',
        ]
        if pac["include_timeline"]:
            tl_p = _add_img(assets_dir / f"tl_{pid}.png", f"tl_{pid}.jpg")
            parts.append(f'<figure><img src="{tl_p}" alt="Life timeline for {h_esc(p["full_name"])}"/><figcaption>Life Timeline ({len(p["events"])} events)</figcaption></figure>')
        ref_cnt = defaultdict(int)
        first_ref = {}
        for ci, ch in enumerate(p["chapters"]):
            parts.append(f'<h2>{h_esc(ch["heading"])}</h2>')
            c_html = []
            for n in ch["cite_nums"]:
                ref_cnt[n] += 1
                rid = f"ref_{pid}_{n}_{ref_cnt[n]}"
                first_ref.setdefault(n, rid)
                c_html.append(f'<a id="{rid}" epub:type="noteref" role="doc-noteref" class="noteref" href="#fn_{pid}_{n}" aria-label="Footnote {n}">{n}</a>')
            parts.append(f'<p>{h_esc(ch["prose"])}' + '<sup class="noteref-sep">,</sup>'.join(c_html) + '</p>')
            pl_idx = ch.get("plate_index")
            if pl_idx is not None and 1 <= pl_idx <= len(p["plates"]):
                pl = p["plates"][pl_idx - 1]
                psrc = _add_img(assets_dir / f"plate_{pid}_{pl_idx}.jpg", f"plate_{pid}_{pl_idx}.jpg")
                parts.append(f'<figure><img src="{psrc}" alt="{h_esc(pl["caption"])}"/><figcaption><strong>FIG. {pl_idx}.</strong> {h_esc(pl["caption"])}</figcaption></figure>')
            if pac["include_map"] and pac["map_after_chapter"] == ci:
                msrc = _add_img(assets_dir / f"map_{pid}.png", f"map_{pid}.jpg")
                parts.append(f'<figure><img src="{msrc}" alt="Documented route map for {h_esc(p["full_name"])}"/><figcaption>Documented Route ({plural(len(p["route_stops"]), "stop")})</figcaption></figure>')
            if pac["include_kinship"] and pac["kinship_after_chapter"] == ci:
                ksrc = _add_img(assets_dir / f"kn_{pid}.png", f"kn_{pid}.jpg")
                parts.append(f'<figure><img src="{ksrc}" alt="Immediate family tree for {h_esc(p["full_name"])}"/><figcaption>Immediate Family</figcaption></figure>')
        fn_parts = [f'<section class="sources-sec" epub:type="endnotes" role="doc-endnotes" aria-labelledby="src-h2-{pid}"><h2 id="src-h2-{pid}">Sources ({len(p["sources"])})</h2>']
        for s in p["sources"]:
            repo = h_esc(s["repository"])
            r_html = f'<a href="{h_esc(s["url"])}">{repo}</a>' if s["url"].startswith(("http://", "https://")) else repo
            bid = first_ref.get(s["num"])
            b_html = f' <a epub:type="backlink" role="doc-backlink" class="backlink" href="#{bid}" aria-label="Return to reference {s["num"]}">↩</a>' if bid else ""
            fn_parts.append(f'<aside epub:type="footnote" role="doc-footnote" class="footnote" id="fn_{pid}_{s["num"]}"><span class="fn-num">{s["num"]}.</span> {h_esc(s["citation"])} ({r_html}){b_html}</aside>')
        fn_parts.append(f'<p class="proof-note"><strong>Research Note:</strong> {h_esc(p["proof_note"])}</p></section>')
        parts.append("\n".join(fn_parts))
        _emit_ch(f"ch10_bio_{bi:02d}", ch_fn, f"{p['full_name']} ({p['span']})", "\n".join(parts))

    # Ch 80: Heirloom Gallery & Lore vs. Records
    gal_parts = ['<p class="kicker">Section~5 · Photographs &amp; Oral Traditions</p><h1>Heirloom Gallery &amp; Family Lore vs. Surviving Records</h1>']
    for gi, gm in enumerate(book["gallery"], 1):
        gp = assets_dir / f"gallery_{gi}.jpg"
        if gp.exists():
            gs = _add_img(gp, f"gallery_{gi}.jpg")
            gal_parts.append(f'<figure><img src="{gs}" alt="{h_esc(gm["caption"])}"/><figcaption><strong>FIG. {gi}.</strong> {h_esc(gm["caption"])}</figcaption></figure>')
    if book["lore_vs_records"]:
        gal_parts.append('<h2>Family Lore vs. Surviving Records</h2>')
        for lr in book["lore_vs_records"]:
            gal_parts.append(f'<div class="callout"><h3>{h_esc(lr["title"])}</h3><p><strong>Family Tradition:</strong> {h_esc(lr["lore"])}</p><p><strong>Surviving Records:</strong> {h_esc(lr["record"])}</p></div>')
    _emit_ch("ch80_gallery", "ch80_gallery.xhtml", "5. Heirloom Gallery & Family Lore", "\n".join(gal_parts))

    # Ch 90: Open Mysteries & Names Guide
    res_parts = ['<p class="kicker">Section~6 · Future Research</p><h1>Open Mysteries &amp; Names Guide</h1><h2>Open Mysteries &amp; Next Leads</h2>']
    for om in book["open_mysteries"]:
        res_parts.append(f'<div class="callout"><p><strong>{h_esc(om["name"])}</strong> ({h_esc(om["span"])})</p><p>{h_esc(om["what_we_know"])} <strong>Still open:</strong> {h_esc(om["unknown"])} <em>Where to look next: {h_esc(om["next_lead"])}</em></p></div>')
    if book["name_guide"]["pronunciations"]:
        res_parts.append('<h2>Names, Patronymics &amp; Pronunciation Guide</h2><table><thead><tr><th>Name / Place</th><th>Spoken Guide</th><th>IPA</th><th>Notes</th></tr></thead><tbody>')
        for pe in book["name_guide"]["pronunciations"][:18]:
            res_parts.append(f'<tr><td><strong>{h_esc(pe["entry"])}</strong></td><td>{h_esc(pe["phonetic"])}</td><td>{h_esc(pe["ipa"])}</td><td>{h_esc(pe["note"])}</td></tr>')
        res_parts.append('</tbody></table>')
    _emit_ch("ch90_research", "ch90_research.xhtml", "6. Open Mysteries & Names Guide", "\n".join(res_parts))

    # Ch 99: Master Index + Repositories + Colophon
    idx_n_parts = []
    for e in book["name_index"]:
        tgt_pid = e["primary_pid"] or (e["mentioned_in"][0] if e["mentioned_in"] else None)
        if tgt_pid and tgt_pid in pid_to_ch:
            idx_n_parts.append(f'<li><a href="{pid_to_ch[tgt_pid]}">{h_esc(e["display"])}</a></li>')
        else:
            idx_n_parts.append(f'<li>{h_esc(e["display"])}</li>')
    idx_p_parts = []
    for e in book["place_index"]:
        tgt_pid = e["pids"][0] if e["pids"] else None
        if tgt_pid and tgt_pid in pid_to_ch:
            idx_p_parts.append(f'<li><a href="{pid_to_ch[tgt_pid]}">{h_esc(e["display"])}</a></li>')
        else:
            idx_p_parts.append(f'<li>{h_esc(e["display"])}</li>')
    repo_html = " · ".join(f'<strong>{h_esc(r["name"])}</strong> ({r["count"]})' for r in book["repositories"])
    col_html = (
        f'<div class="callout"><h2>Colophon &amp; Edition Note</h2>'
        f'<p><strong>{h_esc(book["title"])}</strong> ({book["year_min"]}–{book["year_max"]}) · Hardened Kindle EPUB 3.0 Edition · Compiled December 2026 from {book["stats"]["total_sources"]} cited primary sources. '
        f'{("All living relatives are strictly masked as <em>Living</em> for family privacy." if book["stats"]["living_relatives"] > 0 else "All individuals documented in this volume are historical.")}</p></div>'
    )
    _emit_ch("ch99_index", "ch99_index.xhtml", "7. Master Index of Persons & Places",
             f'<p class="kicker">Section~7 · Cumulative Reference</p><h1>Master Index of Persons &amp; Places</h1>'
             f'<h2>Personal Names ({len(book["name_index"])})</h2><ul>{"".join(idx_n_parts)}</ul>'
             f'<h2>Historical Places ({len(book["place_index"])})</h2><ul>{"".join(idx_p_parts)}</ul>'
             f'<h2>Principal Archives &amp; Repositories</h2><p>{repo_html}</p>{col_html}')

    # nav.xhtml + toc.ncx + content.opf
    nav_rows = []
    bio_sub = [(fn, tl) for fn, tl in nav_links if fn.startswith("ch10_bio_")]
    bio_inserted = False
    for fn, tl in nav_links:
        if fn.startswith("ch10_bio_"):
            if not bio_inserted and bio_sub:
                sub_li = "\n".join(f'          <li><a href="{bfn}">{h_esc(btl)}</a></li>' for bfn, btl in bio_sub)
                nav_rows.append(f'      <li><a href="{bio_sub[0][0]}">4. Family Biographies</a><ol>\n{sub_li}\n        </ol></li>')
                bio_inserted = True
            continue
        nav_rows.append(f'      <li><a href="{fn}">{h_esc(tl)}</a></li>')
    nav_li = "\n".join(nav_rows)
    (oebps / "nav.xhtml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">\n'
        f'<head><meta charset="UTF-8"/><title>Contents</title></head>\n<body>\n'
        f'<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>\n{nav_li}\n</ol></nav>\n</body>\n</html>\n',
        encoding="utf-8",
    )
    manifest_items.append(("nav_doc", "nav.xhtml", "application/xhtml+xml", "nav"))

    book_uuid = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_DNS, 'kinloom.fullbook.' + book['tree_key'])}"
    ncx_pts = "\n".join(
        f'    <navPoint id="np-{i}" playOrder="{i}"><navLabel><text>{h_esc(tl)}</text></navLabel><content src="{fn}"/></navPoint>'
        for i, (fn, tl) in enumerate(nav_links, 1)
    )
    (oebps / "toc.ncx").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n'
        f'  <head><meta name="dtb:uid" content="{book_uuid}"/><meta name="dtb:depth" content="1"/></head>\n'
        f'  <docTitle><text>{h_esc(book["title"])}</text></docTitle>\n'
        f'  <navMap>\n{ncx_pts}\n  </navMap>\n</ncx>\n',
        encoding="utf-8",
    )
    manifest_items.append(("ncx_doc", "toc.ncx", "application/x-dtbncx+xml", ""))

    man_xml = "\n".join(
        f'    <item id="{mid}" href="{href}" media-type="{mt}"' + (f' properties="{prop}"' if prop else '') + '/>'
        for mid, href, mt, prop in manifest_items
    )
    sp_xml = "\n".join(f'    <itemref idref="{sid}"/>' for sid in spine_ids)
    (oebps / "content.opf").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" prefix="schema: http://schema.org/">\n'
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        f'    <dc:identifier id="pub-id">{book_uuid}</dc:identifier>\n'
        f'    <dc:title>{h_esc(book["title"])}</dc:title>\n'
        '    <dc:creator>Kinloom Family History</dc:creator>\n'
        '    <dc:language>en</dc:language>\n'
        '    <meta property="dcterms:modified">2026-12-06T22:00:00Z</meta>\n'
        '    <meta property="schema:accessMode">textual</meta>\n'
        '    <meta property="schema:accessMode">visual</meta>\n'
        '    <meta property="schema:accessibilityFeature">tableOfContents</meta>\n'
        '    <meta property="schema:accessibilityHazard">none</meta>\n'
        '    <meta name="cover" content="cover_img"/>\n'
        '  </metadata>\n'
        f'  <manifest>\n{man_xml}\n  </manifest>\n'
        f'  <spine toc="ncx_doc">\n{sp_xml}\n  </spine>\n'
        '</package>\n',
        encoding="utf-8",
    )

    with zipfile.ZipFile(out_epub, "w") as zf:
        zf.write(epub_dir / "mimetype", "mimetype", compress_type=zipfile.ZIP_STORED)
        for root, _, files in os.walk(epub_dir):
            for fn in sorted(files):
                fp = Path(root) / fn
                rel = fp.relative_to(epub_dir).as_posix()
                if rel == "mimetype":
                    continue
                zf.write(fp, rel, compress_type=zipfile.ZIP_DEFLATED)

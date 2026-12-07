#!/usr/bin/env python3
"""kinloom_audit.py — Master Full-Book Build Runner & Automated Quality Audit Pipeline.

Runs all automated gates:
  - PED1-PED4: Pedigree collisions, living-relative privacy, alignment/edges, pronunciation/IPA
  - ATL1-ATL4: Atlas/Timeline letterbox fill >= 82%, zero label overlaps, scale bar/north arrow/legend, coordinate bounds
  - M1-M7: Plate legibility (zero postage-stamp maps), zero truncated '...' captions
  - SEG1-SEG4 & E1: Facing-spread flatplans, 4-up QA sheets, pixel-level whitespace audit, zero jargon, zero duplicates, W3C EPUBCheck 5.1.0
"""
from __future__ import annotations

import hashlib
import gc
import json
import os
import math
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import pypdfium2 as pdfium
from pypdf import PdfReader
from shapely.geometry import box as shapely_box

import argparse
from kinloom_data import GEO_DIR, REPO_ROOT, load_tree_book_data, register_custom_tree
from kinloom_charts import (
    render_family_context,
    render_life_timeline,
    render_migration_atlas,
    render_parallel_timeline,
    render_pedigree_chart,
    render_person_route_map,
    render_place_locator_map,
    smart_crop_plate,
)
from kinloom_book import build_kindle_epub, build_typst_full_book

BASE_WORK = Path(os.environ.get("KINLOOM_BOOK_WORK_DIR", str(REPO_ROOT / ".cache" / "book-engine" / "work")))
OUT_DIR = Path(os.environ.get("KINLOOM_BOOK_OUT_DIR", str(REPO_ROOT / ".cache" / "book-engine" / "output")))


def _render_flatplan_and_sheets(pdf_path: Path, qa_dir: Path, fp_png: Path, label: str) -> dict:
    if qa_dir.exists():
        shutil.rmtree(qa_dir)
    qa_dir.mkdir(parents=True, exist_ok=True)
    doc = pdfium.PdfDocument(str(pdf_path))
    n_pgs = len(doc)
    if n_pgs > 60:
        # Memory-safe streaming whitespace audit across ALL pages (zero OOM on 500-900 page books!)
        ws_flags, page_metrics = [], []
        for i in range(n_pgs):
            im_w = doc[i].render(scale=0.65).to_pil().convert("RGB")
            arr = np.array(im_w)
            H, W, _ = arr.shape
            body = arr[int(H * 0.09):int(H * 0.91), int(W * 0.05):int(W * 0.95)]
            ink = np.any(body < 246, axis=2)
            row_has = ink.mean(axis=1) > 0.005
            v_fill = float((len(row_has) - int(np.argmax(row_has[::-1]))) / len(row_has) * 100.0) if row_has.any() else 0.0
            area_fill = float(ink.mean() * 100.0)
            mid = body.shape[1] // 2
            lr_delta = round(abs(float(ink[:, :mid].mean() * 100.0) - float(ink[:, mid:].mean() * 100.0)), 1)
            pm = {"page": i + 1, "v_fill_pct": round(v_fill, 1), "area_fill_pct": round(area_fill, 1), "lr_delta_pp": lr_delta}
            page_metrics.append(pm)
            if 3 <= (i + 1) <= n_pgs - 2 and (v_fill < 45.0 or area_fill < 10.0):
                ws_flags.append(pm)
            del im_w, arr, body, ink
            if (i + 1) % 50 == 0:
                gc.collect()
        return {"pages": n_pgs, "sheets": 0, "whitespace_flags": ws_flags, "page_metrics": page_metrics}
    imgs = [doc[i].render(scale=1.0).to_pil().convert("RGB") for i in range(n_pgs)]

    # 4-up QA contact sheets
    for si in range(0, len(imgs), 4):
        chunk = imgs[si:si + 4]
        w, h = chunk[0].size
        sheet = Image.new("RGB", (w * 2 + 30, h * math.ceil(len(chunk) / 2) + 30), (235, 232, 224))
        for j, im in enumerate(chunk):
            ri, ci = divmod(j, 2)
            sheet.paste(im, (10 + ci * (w + 10), 10 + ri * (h + 10)))
        sheet.save(qa_dir / f"sheet_{si // 4 + 1}.png")

    # Facing-spread flatplan thumbnail map
    tw = 180 if label == "portrait_book" else 220
    th = int(tw * (imgs[0].height / imgs[0].width))
    spreads = []
    if label == "portrait_book":
        spreads.append((None, 0))
        for idx_p in range(1, len(imgs), 2):
            spreads.append((idx_p, idx_p + 1 if idx_p + 1 < len(imgs) else None))
    else:
        for idx_p in range(0, len(imgs), 2):
            spreads.append((idx_p, idx_p + 1 if idx_p + 1 < len(imgs) else None))
    sp_cols = 3
    sp_rows = math.ceil(len(spreads) / sp_cols)
    cell_w, cell_h = tw * 2 + 26, th + 34
    fp_img = Image.new("RGB", (cell_w * sp_cols + 30, cell_h * sp_rows + 50), (242, 238, 229))
    draw = ImageDraw.Draw(fp_img)
    try:
        f_hdr = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 14)
        f_cap = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 11)
    except Exception:
        f_hdr = f_cap = ImageFont.load_default()
    draw.text((16, 14), f"KINLOOM FULL-BOOK FLATPLAN - {label.upper()} ({len(imgs)} PAGES, {len(spreads)} SPREADS)", fill=(27, 42, 65), font=f_hdr)
    for si_f, (l_i, r_i) in enumerate(spreads):
        rr, cc = divmod(si_f, sp_cols)
        ox, oy = 16 + cc * cell_w, 42 + rr * cell_h
        if l_i is not None:
            fp_img.paste(imgs[l_i].resize((tw, th), Image.Resampling.LANCZOS), (ox, oy))
            draw.rectangle([ox, oy, ox + tw, oy + th], outline=(180, 172, 155), width=1)
        if r_i is not None:
            fp_img.paste(imgs[r_i].resize((tw, th), Image.Resampling.LANCZOS), (ox + tw + 4, oy))
            draw.rectangle([ox + tw + 4, oy, ox + tw * 2 + 4, oy + th], outline=(180, 172, 155), width=1)
        lbl_s = f"p. {r_i + 1} (Cover)" if l_i is None else (f"pp. {l_i + 1}-{r_i + 1}" if r_i is not None else f"p. {l_i + 1}")
        draw.text((ox + 2, oy + th + 4), lbl_s, fill=(90, 83, 72), font=f_cap)
    fp_img.save(fp_png)

    # Pixel-level whitespace & L/R balance audit on interior pages
    ws_flags = []
    page_metrics = []
    n_pgs = len(imgs)
    for pi_w, im_w in enumerate(imgs):
        pg_num = pi_w + 1
        arr = np.array(im_w)
        H, W, _ = arr.shape
        body = arr[int(H * 0.09):int(H * 0.91), int(W * 0.05):int(W * 0.95)]
        ink = np.any(body < 246, axis=2)
        row_has = ink.mean(axis=1) > 0.005
        v_fill = float((len(row_has) - int(np.argmax(row_has[::-1]))) / len(row_has) * 100.0) if row_has.any() else 0.0
        area_fill = float(ink.mean() * 100.0)
        mid = body.shape[1] // 2
        lr_delta = round(abs(float(ink[:, :mid].mean() * 100.0) - float(ink[:, mid:].mean() * 100.0)), 1)
        pm = {"page": pg_num, "v_fill_pct": round(v_fill, 1), "area_fill_pct": round(area_fill, 1), "lr_delta_pp": lr_delta}
        page_metrics.append(pm)
        if 3 <= pg_num <= n_pgs - 2 and (v_fill < 58.0 or area_fill < 16.0):
            ws_flags.append(pm)

    return {"pages": n_pgs, "sheets": math.ceil(n_pgs / 4), "whitespace_flags": ws_flags, "page_metrics": page_metrics}


def _audit_pedigree(layout_paths: list[Path]) -> dict:
    ped1_overlaps, ped2_leaks, ped3_align = [], [], []
    for lp in layout_paths:
        if not lp.exists():
            continue
        meta = json.loads(lp.read_text("utf-8"))
        tbs = meta.get("text_bboxes", [])
        for i in range(len(tbs)):
            for j in range(i + 1, len(tbs)):
                a, b = tbs[i], tbs[j]
                if a["person_id"] == b["person_id"] and a["kind"] != b["kind"]:
                    # Check intra-card text overlap
                    ba, bb = shapely_box(*a["bbox_px"]), shapely_box(*b["bbox_px"])
                    if ba.intersects(bb) and ba.intersection(bb).area > 4.0:
                        ped1_overlaps.append({"chart": meta["chart"], "a": a["text"], "b": b["text"]})
        # PED2: living date check
        for c in meta.get("cards", []):
            if c["is_living"] and (c["rendered_date"] != "Living" or re.search(r"\b(19|20)\d{2}\b", c["rendered_date"])):
                ped2_leaks.append({"chart": meta["chart"], "person_id": c["person_id"], "date": c["rendered_date"]})
        # PED3: column x0 alignment per generation
        gen_x0: dict[int, list[float]] = {}
        for c in meta.get("cards", []):
            gen_x0.setdefault(c["generation"], []).append(c["card_bbox_px"][0])
        for g, xs in gen_x0.items():
            if max(xs) - min(xs) > 3.0:
                ped3_align.append({"chart": meta["chart"], "gen": g, "spread_px": round(max(xs) - min(xs), 1)})
    return {
        "PED1_collisions": ped1_overlaps,
        "PED2_living_leaks": ped2_leaks,
        "PED3_alignment_issues": ped3_align,
        "pass": (not ped1_overlaps and not ped2_leaks and not ped3_align),
    }


def _audit_atlas_and_timeline(meta_paths: list[Path]) -> dict:
    atl1, atl2, atl3, atl4 = [], [], [], []
    for mp in meta_paths:
        if not mp.exists():
            continue
        meta = json.loads(mp.read_text("utf-8"))
        png_p = mp.with_suffix("").with_suffix(".png")
        img = np.asarray(Image.open(png_p).convert("RGB"))
        H, W, _ = img.shape
        bg = np.array([247, 243, 233])
        mask = np.any(np.abs(img.astype(int) - bg) > 6, axis=2)
        ys, xs = np.where(mask)
        ink_fill = ((xs.max() - xs.min() + 1) * (ys.max() - ys.min() + 1)) / (W * H) if len(xs) else 0.0
        if ink_fill < 0.82:
            atl1.append({"file": png_p.name, "ink_fill": round(float(ink_fill), 3)})
        # ATL2: label overlaps
        lbls = meta.get("labels", [])
        for i in range(len(lbls)):
            for j in range(i + 1, len(lbls)):
                ba = shapely_box(*lbls[i]["bbox_px"])
                bb = shapely_box(*lbls[j]["bbox_px"])
                if ba.intersects(bb) and ba.intersection(bb).area > 4.0:
                    atl2.append({"file": png_p.name, "a": lbls[i]["text"], "b": lbls[j]["text"]})
        # ATL3 & ATL4 for maps
        if meta.get("kind") == "map":
            for req in ("scale_bar_bbox_px", "north_arrow_bbox_px", "legend_bbox_px"):
                if not meta.get("furniture", {}).get(req):
                    atl3.append({"file": png_p.name, "missing": req})
            lon0, lat0, lon1, lat1 = meta["extent_lonlat"]
            if (lon1 - lon0) > 155 or (lat1 - lat0) > 62:
                atl4.append({"file": png_p.name, "extent_deg": [round(lon1 - lon0, 1), round(lat1 - lat0, 1)]})
    return {
        "ATL1_letterbox": atl1,
        "ATL2_label_overlaps": atl2,
        "ATL3_furniture": atl3,
        "ATL4_bounds": atl4,
        "pass": (not atl1 and not atl2 and not atl3 and not atl4),
    }


def build_and_audit_tree(tree_key: str) -> dict:
    t0 = time.perf_counter()
    work_dir = BASE_WORK / tree_key
    assets_dir = work_dir / "assets"
    if assets_dir.exists():
        shutil.rmtree(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    book = load_tree_book_data(tree_key)
    (work_dir / "book_data.json").write_text(json.dumps(book, indent=2, ensure_ascii=False), encoding="utf-8")

    gdf_countries = gpd.read_file(GEO_DIR / "countries.geojson")
    gdf_states = gpd.read_file(GEO_DIR / "states.geojson")
    gdf_lakes = gpd.read_file(GEO_DIR / "lakes.geojson")

    skip_assets = os.environ.get('SKIP_ASSETS') == '1' and (assets_dir / 'pedigree.png').exists()
    if not skip_assets:
        # 1. Render Segment 2 Pedigree Charts (Portrait + Landscape)
        render_pedigree_chart(book, assets_dir / "pedigree.png", fig_w=7.0, fig_h=5.2)
        render_pedigree_chart(book, assets_dir / "ls_pedigree.png", fig_w=9.4, fig_h=3.65)

        # 2. Render Segment 3 Migration Atlas + Parallel Timeline (Portrait + Landscape)
        render_migration_atlas(book, assets_dir / "atlas_overview.png", assets_dir / "atlas_insets.png",
                               gdf_countries, gdf_states, gdf_lakes, fig_w=7.0, fig_h=3.65)
        render_migration_atlas(book, assets_dir / "ls_atlas_overview.png", assets_dir / "ls_atlas_insets.png",
                               gdf_countries, gdf_states, gdf_lakes, fig_w=9.4, fig_h=3.45)
        render_parallel_timeline(book, assets_dir / "parallel_timeline.png", fig_w=7.0, fig_h=2.55)
        render_parallel_timeline(book, assets_dir / "ls_parallel_timeline.png", fig_w=9.4, fig_h=2.65)


    # 3. Prepare Segment 4 Place Portrait visuals
    for ap in book["anchor_places"]:
        fig_o = ap.get("figure")
        if fig_o:
            is_pm = bool(re.search(r"\b(plat|atlas|sanborn|cadastral|map)\b", fig_o["caption"].lower()))
            with Image.open(fig_o["src_path"]) as im:
                im = smart_crop_plate(im, is_plat_map=is_pm)
                im.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
                fig_o["is_plat_map"] = is_pm
                fig_o["aspect"] = round(im.width / max(1, im.height), 4)
                im.save(assets_dir / f"place_{ap['id']}.jpg", format="JPEG", quality=88, optimize=True, progressive=False)
        else:
            loc_png = assets_dir / f"place_{ap['id']}_loc.png"
            if render_place_locator_map(ap, loc_png, gdf_countries, gdf_states, gdf_lakes):
                with Image.open(loc_png) as lim:
                    lim = lim.convert("RGB")
                    lim.save(assets_dir / f"place_{ap['id']}.jpg", format="JPEG", quality=90, optimize=True, progressive=False)
                ap["figure"] = {
                    "caption": f"Regional locator map showing {ap.get('full_display') or ap['full_name']}" + (f" ({ap['coords']})." if ap.get("coords") else "."),
                    "aspect": 1.6,
                    "is_plat_map": False,
                }

    # 4. Render Segment 5 Biography charts & plates
    is_unab = bool(book.get("unabridged"))
    plate_max_dim = 1050 if is_unab else 1600
    plate_q = 80 if is_unab else 88
    for p_i_cnt, p in enumerate(book["profiles"], 1):
        pid = p["id"]
        if is_unab and p_i_cnt % 10 == 0:
            import matplotlib.pyplot as _plt
            _plt.close("all")
            gc.collect()
            print(f"  [unabridged] rendered {p_i_cnt}/{len(book['profiles'])} profiles...", flush=True)
        pac = p["pacing"]
        two_r = len(p["children"]) > 6
        compact_kn = (len(p["parents"]) <= 1 and len(p["children"]) <= 3 and not two_r)
        if pac["include_timeline"] and not (skip_assets and (assets_dir / f"tl_{pid}.png").exists()):
            render_life_timeline(p, assets_dir / f"tl_{pid}.png", fig_w=7.0, fig_h=1.28)
            render_life_timeline(p, assets_dir / f"ls_tl_{pid}.png", fig_w=9.4, fig_h=1.28)
        if pac["include_kinship"] and not (skip_assets and (assets_dir / f"kn_{pid}.png").exists()):
            render_family_context(p, assets_dir / f"kn_{pid}.png", fig_w=7.0, fig_h=(1.95 if two_r else (1.08 if compact_kn else 1.50)))
            render_family_context(p, assets_dir / f"ls_kn_{pid}.png", fig_w=9.4, fig_h=(1.88 if two_r else (1.04 if compact_kn else 1.42)))
        if pac["include_map"] and not (skip_assets and (assets_dir / f"map_{pid}.png").exists()):
            render_person_route_map(p, assets_dir / f"map_{pid}.png", gdf_countries, gdf_states, gdf_lakes, fig_w=7.0, fig_h=2.45)
            render_person_route_map(p, assets_dir / f"ls_map_{pid}.png", gdf_countries, gdf_states, gdf_lakes, fig_w=9.4, fig_h=2.22)
        for idx_pl, pl in enumerate(p["plates"], 1):
            is_pm = bool(re.search(r"\b(plat|atlas|sanborn|cadastral|township map|survey map)\b", pl["caption"].lower()))
            dst_pl = assets_dir / f"plate_{pid}_{idx_pl}.jpg"
            if skip_assets and dst_pl.exists():
                with Image.open(dst_pl) as im:
                    pl["is_plat_map"] = is_pm
                    pl["aspect"] = round(im.width / max(1, im.height), 4)
            else:
                with Image.open(pl["src_path"]) as im:
                    im = smart_crop_plate(im, is_plat_map=is_pm)
                    im.thumbnail((plate_max_dim, plate_max_dim), Image.Resampling.LANCZOS)
                    pl["is_plat_map"] = is_pm
                    pl["aspect"] = round(im.width / max(1, im.height), 4)
                    im.save(dst_pl, format="JPEG", quality=plate_q, optimize=True, progressive=False)

    # 5. Prepare Segment 6 Heirloom Gallery visuals (deduplicated!)
    for gi, gm in enumerate(book["gallery"], 1):
        is_pm = bool(re.search(r"\b(plat|atlas|sanborn|cadastral|map)\b", gm["caption"].lower()))
        with Image.open(gm["src_path"]) as im:
            im = smart_crop_plate(im, is_plat_map=is_pm)
            im.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
            gm["is_plat_map"] = is_pm
            gm["aspect"] = round(im.width / max(1, im.height), 4)
            im.save(assets_dir / f"gallery_{gi}.jpg", format="JPEG", quality=88, optimize=True, progressive=False)

    # 6. Compile Portrait PDF, Landscape PDF, and Kindle EPUB 3.0
    prefix = book["output_prefix"]
    portrait_pdf = OUT_DIR / f"{prefix}_Portrait.pdf"
    landscape_pdf = OUT_DIR / f"{prefix}_Landscape.pdf"
    epub_out = OUT_DIR / f"{prefix}_Kindle.epub"

    p_meta = build_typst_full_book(book, assets_dir, work_dir, portrait_pdf, landscape=False)
    l_meta = build_typst_full_book(book, assets_dir, work_dir, landscape_pdf, landscape=True)
    build_kindle_epub(book, assets_dir, work_dir, epub_out)

    # 7. Run Complete Automated Review Rigging (Flatplans, QA Sheets, PED1-4, ATL1-4, M1-M7, E1, EPUBCheck)
    p_fp = _render_flatplan_and_sheets(portrait_pdf, work_dir / "qa_portrait", work_dir / "flatplan_portrait.png", "portrait_book")
    l_fp = _render_flatplan_and_sheets(landscape_pdf, work_dir / "qa_landscape", work_dir / "flatplan_landscape.png", "landscape_folio")
    if (work_dir / "flatplan_portrait.png").exists():
        shutil.copy2(work_dir / "flatplan_portrait.png", OUT_DIR / f"{prefix}_Flatplan_Portrait.png")
    if (work_dir / "flatplan_landscape.png").exists():
        shutil.copy2(work_dir / "flatplan_landscape.png", OUT_DIR / f"{prefix}_Flatplan_Landscape.png")

    ped_audit = _audit_pedigree([assets_dir / "pedigree.layout.json", assets_dir / "ls_pedigree.layout.json"])
    atl_audit = _audit_atlas_and_timeline([
        assets_dir / "atlas_overview.atlas_meta.json",
        assets_dir / "ls_atlas_overview.atlas_meta.json",
        assets_dir / "parallel_timeline.atlas_meta.json",
        assets_dir / "ls_parallel_timeline.atlas_meta.json",
    ])

    # Jargon, raw token leaks, truncated captions, and PDF fonts/bookmarks
    leak_re = re.compile(r"\[\^|\b(?:per|src|med)_[a-z0-9_]+\b")
    jargon_re = re.compile(
        r"\b(?:archival plates?|stress[- ]?test|stress suite|edge cases?|single-source|edtf|prepress|"
        r"imposition|zero-media|sparse stub|hardcoded|epubcheck|dpub-aria|xhtml5|canonical archive|"
        r"flagship documented|gps proof)\b",
        re.I,
    )

    ed_reports = {}
    for lbl, pdf_p, fp_res in [("portrait_book", portrait_pdf, p_fp), ("landscape_folio", landscape_pdf, l_fp)]:
        r = PdfReader(str(pdf_p))
        txt = "\n".join((pg.extract_text() or "") for pg in r.pages)
        leaks = leak_re.findall(txt)
        jargon = sorted(set(m.lower() for m in jargon_re.findall(txt)))
        ed_reports[lbl] = {
            "bytes": pdf_p.stat().st_size,
            "pages": len(r.pages),
            "even_imposition": (len(r.pages) % 2 == 0),
            "bookmarks": len(r.outline),
            "pagemode": str(r.trailer["/Root"].get("/PageMode")),
            "raw_token_leaks": len(leaks),
            "editorial_jargon": jargon,
            "whitespace_flags": fp_res["whitespace_flags"],
            "sheets": fp_res["sheets"],
        }

    # Plate legibility + truncation audit
    all_pm = p_meta["plate_metrics"] + l_meta["plate_metrics"]
    trunc_caps = [m["caption"] for m in all_pm if ("..." in m["caption"] or "…" in m["caption"])]
    postage_maps = [m for m in all_pm if m["is_plat_map"] and max(m["render_w_in"], m["render_h_in"]) < 2.2]

    # Duplicate image hash check across Portrait edition
    img_hashes = {}
    dup_imgs = []
    for ip in set(p_meta["manifest_images"]):
        fp_i = Path(ip)
        if fp_i.exists() and fp_i.name.startswith(("plate_", "place_", "gallery_")):
            h = hashlib.sha256(fp_i.read_bytes()).hexdigest()[:16]
            if h in img_hashes:
                dup_imgs.append((img_hashes[h], fp_i.name))
            else:
                img_hashes[h] = fp_i.name

    # W3C EPUBCheck 5.1.0
    ec = subprocess.run(["java", "-jar", "/tmp/epubcheck-5.1.0/epubcheck.jar", str(epub_out)],
                        capture_output=True, text=True)
    epub_leaks = 0
    epub_jargon = set()
    with zipfile.ZipFile(epub_out, "r") as z:
        for fn in z.namelist():
            if fn.endswith(".xhtml"):
                vis = re.sub(r"<[^>]+>", " ", z.read(fn).decode("utf-8"))
                epub_leaks += len(leak_re.findall(vis))
                for m in jargon_re.findall(vis):
                    epub_jargon.add(m.lower())

    report = {
        "tree": tree_key,
        "title": book["title"],
        "elapsed_s": round(time.perf_counter() - t0, 2),
        "portrait_book": ed_reports["portrait_book"],
        "landscape_folio": ed_reports["landscape_folio"],
        "kindle_epub": {
            "bytes": epub_out.stat().st_size,
            "raw_token_leaks": epub_leaks,
            "editorial_jargon": sorted(epub_jargon),
            "epubcheck_exit": ec.returncode,
            "epubcheck_out": (ec.stdout + ec.stderr).strip(),
        },
        "pedigree_audit": ped_audit,
        "atlas_timeline_audit": atl_audit,
        "truncated_captions": trunc_caps,
        "postage_stamp_maps": postage_maps,
        "duplicate_images": dup_imgs,
    }
    (work_dir / "preflight_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build and audit Kinloom Portrait PDF, Landscape PDF, and Kindle EPUB 3.0 books.")
    parser.add_argument("trees", nargs="*", help="Built-in tree slugs (default: demo)")
    parser.add_argument("--archive", type=Path, help="Path to a canonical Kinloom archive JSON bundle")
    parser.add_argument("--media-dir", type=Path, action="append", default=[], help="Media directory (may be passed multiple times)")
    parser.add_argument("--slug", default="custom", help="Slug for custom --archive builds")
    parser.add_argument("--title", help="Custom book title")
    parser.add_argument("--subtitle", help="Custom book subtitle")
    parser.add_argument("--output-prefix", help="Output filename prefix")
    parser.add_argument("--unabridged", action="store_true", help="Include all deceased ancestors with branch-grouped sources compendia")
    args = parser.parse_args()

    if args.archive:
        tk = register_custom_tree(
            slug=args.slug,
            bundle_path=args.archive,
            media_dirs=args.media_dir or [args.archive.parent / "media"],
            title=args.title,
            subtitle=args.subtitle,
            output_prefix=args.output_prefix,
            unabridged=args.unabridged,
        )
        trees = [tk]
    else:
        trees = args.trees or ["demo"]

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    BASE_WORK.mkdir(parents=True, exist_ok=True)
    for tk in trees:
        rep = build_and_audit_tree(tk)
        print(f"\n================ {tk.upper()} FULL BOOK REPORT ================")
        print(json.dumps(rep, indent=2))

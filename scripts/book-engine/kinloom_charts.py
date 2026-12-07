#!/usr/bin/env python3
"""kinloom_charts.py — High-DPI (300 DPI) visual renderers for all Kinloom full-book segments.

Renders:
  - Segment 2: Multi-Generation 4-Gen Pedigree Chart (with .layout.json sidecar for PED1-PED3)
  - Segment 3: Family Migration Atlas (Overview + Dual Regional Detail Insets, .atlas_meta.json for ATL1-ATL4)
  - Segment 3: Parallel Double-Track Historical Timeline (.atlas_meta.json for ATL1-ATL4)
  - Segment 4: Miniature Regional Locator Maps for Anchor Communities without archival photos
  - Segment 5: Per-person Life-Arc Timeline, Immediate Family Context, and Personal Route Map
  - Smart Archival Plate Cropper (Rule M2: inner-frame trim for plat maps + black scanner border trim)
"""
from __future__ import annotations

import json
import math
import re
import textwrap
from pathlib import Path

import geopandas as gpd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as patches
from matplotlib.path import Path as MplPath
import numpy as np
from PIL import Image
from pyproj import Transformer
from shapely.geometry import box as shapely_box

NAVY = "#1B2A41"
RUST = "#8C381E"
VERMILION = "#C24B1D"
CREAM = "#F7F3E9"
LAND = "#EFE9D8"
WATER = "#DAE5EE"
INK = "#1E1C1A"
MUTED = "#5A5348"
RULE = "#C8BFA8"

BRANCH_PALETTE = ["#1E3A5F", "#8B3A3A", "#2D6A4F", "#9A6B26", "#5B4B8A", "#2F6B6B"]

BRANCH_COLORS = {
    "lincoln": "#1E3A5F",
    "todd_edwards": "#8B3A3A",
    "hanks": "#2D6A4F",
    "harlan": "#9A6B26",
}

BRANCH_LABELS = {
    "lincoln": "Lincoln",
    "todd_edwards": "Todd & Edwards",
    "hanks": "Hanks",
    "harlan": "Harlan",
}

GEN_COLORS = {
    1: "#8B3A2B",  # Founders (terracotta)
    2: "#C27D2C",  # Expansion (ochre)
    3: "#2F6B6B",  # Settlement (slate teal)
    4: "#3A4F7A",  # Modern (archive navy)
}


def _splice_redacted_document(im: Image.Image) -> Image.Image:
    """Collapse huge solid-black horizontal redaction bands on light-paper scans into clean archival break seams."""
    arr = np.array(im)
    h, w, _ = arr.shape
    if h < 200 or w < 300:
        return im
    lum = arr.mean(axis=2)
    # Safety guard: only run on light-paper documents (never dark portraits or headstone photos)
    if np.percentile(lum, 90) < 190:
        return im
    inner = lum[:, int(w * 0.14):int(w * 0.86)]
    row_p80 = np.percentile(inner, 80, axis=1)
    row_std = inner.std(axis=1)
    red_mask = (row_p80 < 35) & (row_std < 30)
    if red_mask.mean() < 0.26:
        return im

    # Find contiguous redacted bands >= 4% of image height
    min_band = max(24, int(h * 0.04))
    cut_bands = []
    i = 0
    while i < h:
        if red_mask[i]:
            j = i
            while j < h and red_mask[j]:
                j += 1
            if (j - i) >= min_band:
                cut_bands.append((i, j))
            i = j
        else:
            i += 1
    if not cut_bands:
        return im

    # Build kept horizontal strips with small padding
    pad_y = max(6, int(h * 0.008))
    kept = []
    cur = 0
    for b0, b1 in cut_bands:
        s0 = cur
        s1 = min(h, b0 + pad_y)
        if s1 - s0 >= 18:
            kept.append((s0, s1))
        cur = max(0, b1 - pad_y)
    if h - cur >= 18:
        kept.append((cur, h))
    if len(kept) < 1:
        return im
    kept_h = sum(b - a for a, b in kept)
    if kept_h >= int(h * 0.80):
        return im

    # Splice kept strips vertically with a crisp archival cream break bar + dashed hairline
    seam_h = max(18, int(w * 0.016))
    seam = np.full((seam_h, w, 3), (247, 243, 233), dtype=np.uint8)
    seam[1:3, :] = (180, 172, 158)
    seam[seam_h - 3:seam_h - 1, :] = (180, 172, 158)
    mid = seam_h // 2
    dash_w = max(8, w // 80)
    for x0 in range(0, w, dash_w * 2):
        seam[max(0, mid - 1):min(seam_h, mid + 1), x0:min(w, x0 + dash_w)] = (130, 122, 110)

    pieces = []
    for idx_k, (a, b) in enumerate(kept):
        if idx_k > 0:
            pieces.append(seam)
        pieces.append(arr[a:b, :, :])
    return Image.fromarray(np.vstack(pieces))


def smart_crop_plate(im: Image.Image, is_plat_map: bool = False) -> Image.Image:
    """Rule M2: Trim dead white scanned margins, dark black scanner borders, and solid-black redaction blocks."""
    im = im.convert("RGB")
    arr = np.array(im)
    h, w, _ = arr.shape

    # 1. Trim outer white margin using median luminance > 238 so inner dark HABS scanner frames are exposed
    lum = arr.mean(axis=2)
    t0, b0, l0, r0 = 0, h, 0, w
    max_wy, max_wx = int(h * 0.16), int(w * 0.16)
    while t0 < max_wy and np.median(lum[t0, :]) > 238:
        t0 += 1
    while b0 > h - max_wy and np.median(lum[b0 - 1, :]) > 238:
        b0 -= 1
    while l0 < max_wx and np.median(lum[:, l0]) > 238:
        l0 += 1
    while r0 > w - max_wx and np.median(lum[:, r0 - 1]) > 238:
        r0 -= 1
    if t0 > 2 or b0 < h - 2 or l0 > 2 or r0 < w - 2:
        im = im.crop((l0, t0, r0, b0))
        arr = np.array(im)
        h, w, _ = arr.shape
        lum = arr.mean(axis=2)

    # 2. Trim thick dark scanner borders (e.g. HABS black film frames up to 20% width), stepping past 1-3px anti-aliased edge transitions
    top_b, bot_b, left_b, right_b = 0, h, 0, w
    max_trim_y, max_trim_x = int(h * 0.22), int(w * 0.22)
    if h > 10 and np.median(lum[min(h - 1, 3), :]) < 58:
        while top_b < max_trim_y and (np.median(lum[top_b, :]) < 58 or (top_b < 4 and np.median(lum[min(h - 1, top_b + 3), :]) < 58)):
            top_b += 1
    if h > 10 and np.median(lum[max(0, h - 4), :]) < 58:
        while bot_b > h - max_trim_y and (np.median(lum[bot_b - 1, :]) < 58 or (h - bot_b < 4 and np.median(lum[max(0, bot_b - 4), :]) < 58)):
            bot_b -= 1
    if w > 10 and np.median(lum[:, min(w - 1, 3)]) < 58:
        while left_b < max_trim_x and (np.median(lum[:, left_b]) < 58 or (left_b < 4 and np.median(lum[:, min(w - 1, left_b + 3)]) < 58)):
            left_b += 1
    if w > 10 and np.median(lum[:, max(0, w - 4)]) < 58:
        while right_b > w - max_trim_x and (np.median(lum[:, right_b - 1]) < 58 or (w - right_b < 4 and np.median(lum[:, max(0, right_b - 4)]) < 58)):
            right_b -= 1
    if top_b > 2 or bot_b < h - 2 or left_b > 2 or right_b < w - 2:
        im = im.crop((left_b, top_b, right_b, bot_b))
        arr = np.array(im)
        h, w, _ = arr.shape

    # 3. Collapse solid-black interior redaction bands on light-paper censuses/orders
    if not is_plat_map:
        im = _splice_redacted_document(im)
        arr = np.array(im)
        h, w, _ = arr.shape

    non_white = np.any(arr < 220, axis=2)

    if is_plat_map:
        my, mx = int(h * 0.11), int(w * 0.11)
        inner = non_white[my:h - my, mx:w - mx]
        row_m = inner.mean(axis=1) > 0.004
        col_m = inner.mean(axis=0) > 0.004
        if row_m.any() and col_m.any():
            iy0 = my + int(np.argmax(row_m))
            iy1 = my + int(inner.shape[0] - 1 - np.argmax(row_m[::-1]))
            ix0 = mx + int(np.argmax(col_m))
            ix1 = mx + int(inner.shape[1] - 1 - np.argmax(col_m[::-1]))
            touches_edge = (iy0 <= my + 6) or (iy1 >= h - my - 7) or (ix0 <= mx + 6) or (ix1 >= w - mx - 7)
            pad = max(24, int(min(h, w) * 0.022))
            cy0, cy1 = max(0, iy0 - pad), min(h, iy1 + 1 + pad)
            cx0, cx1 = max(0, ix0 - pad), min(w, ix1 + 1 + pad)
            kept_area = ((cx1 - cx0) * (cy1 - cy0)) / (w * h)
            if (not touches_edge) and kept_area < 0.78:
                return im.crop((cx0, cy0, cx1, cy1))

    nw_out = np.any(arr < 240, axis=2)
    row_m = nw_out.mean(axis=1) > 0.003
    col_m = nw_out.mean(axis=0) > 0.003
    if row_m.any() and col_m.any():
        y0, y1 = int(np.argmax(row_m)), int(h - 1 - np.argmax(row_m[::-1]))
        x0, x1 = int(np.argmax(col_m)), int(w - 1 - np.argmax(col_m[::-1]))
        pad = 12
        return im.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + 1 + pad), min(h, y1 + 1 + pad)))
    return im


def _short_lbl(s: str, n: int) -> str:
    s = re.sub(r"\s+", " ", (s or "")).strip()
    if len(s) <= n:
        return s
    cut = s[:n].rsplit(" ", 1)[0].rstrip(",;:-–—(")
    return cut if len(cut) >= 6 else s[:n].strip()


def _clean_span_for_card(span: str) -> str:
    """Replace raw '–?' unknown death notation with clean 'b. ...'."""
    s = (span or "").strip()
    m = re.match(r"^(ca\.\s*\d{4}|\d{4})\s*[–-]\s*\?$", s)
    if m:
        return f"b. {m.group(1)}"
    return s


# ── SEGMENT 2: 4-GENERATION PEDIGREE CHART (with .layout.json sidecar for PED1-PED3) ──
def render_pedigree_chart(book: dict, out_png: Path, fig_w: float = 7.0, fig_h: float = 5.4) -> None:
    ped = book["pedigree"]
    nodes = ped["nodes"]
    edges = ped["edges"]
    by_gen: dict[int, list[dict]] = {0: [], 1: [], 2: [], 3: []}
    for nd in nodes:
        g = min(3, max(0, int(nd["generation"])))
        by_gen[g].append(nd)
    max_g = max([g for g, lst in by_gen.items() if lst] or [0])
    n_cols = max(2, max_g + 1)
    max_col_cards = max(len(by_gen.get(g, [])) for g in range(n_cols))

    # Dynamically fit figure height to tree density so compact trees (e.g. Demo 4 GGP) don't float in a huge beige void
    if max_col_cards <= 4:
        fig_h = min(fig_h, 3.65 if fig_w >= 8.5 else 3.85)
    elif max_col_cards <= 6:
        fig_h = min(fig_h, 4.35 if fig_w >= 8.5 else 4.65)
    else:
        fig_h = 3.85 if fig_w >= 8.5 else 5.55

    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.015, 0.085, 0.97, 0.89])
    ax.set_facecolor(CREAM)
    ax.set_xlim(0, 100)
    ax.set_ylim(0, 100)
    ax.axis("off")

    gutter = 4.6
    col_w = (96.0 - gutter * (n_cols - 1)) / n_cols
    col_x0 = [2.0 + c * (col_w + gutter) for c in range(n_cols)]

    # Generation headers
    gen_titles = ["FOCAL PERSON", "PARENTS", "GRANDPARENTS", "GREAT-GRANDPARENTS"]
    for c in range(n_cols):
        ax.text(col_x0[c] + col_w / 2, 98.5, gen_titles[c] if c < len(gen_titles) else f"GEN {c}",
                ha="center", va="top", fontsize=6.4, fontweight="bold", color=MUTED, family="DejaVu Sans")

    # Compute node positions cleanly spaced vertically per column (generous card height for Gen-3/4 in Landscape)
    pos: dict[str, tuple[float, float, float, float]] = {}  # id -> (x0, y0, w, h)
    for g in range(n_cols):
        lst = by_gen.get(g, [])
        if not lst:
            continue
        k = len(lst)
        avail_h = 90.0
        gap_y = 2.6 if k <= 4 else 1.85
        max_card_h = 18.0 if k <= 4 else 13.8
        card_h = min(max_card_h, max(8.8, (avail_h - gap_y * (k - 1)) / max(1, k)))
        total_h = k * card_h + (k - 1) * gap_y
        y_top = 47.0 + total_h / 2.0
        for idx_n, nd in enumerate(lst):
            yc = y_top - idx_n * (card_h + gap_y) - card_h / 2.0
            pos[nd["id"]] = (col_x0[g], yc - card_h / 2.0, col_w, card_h)

    # Draw connectors first (zorder=1)
    edge_records = []
    has_any_adoptive = False
    adoptive_y_targets: dict[str, list[tuple[float, float, float]]] = {}
    for ed in edges:
        cid, pid_e = ed["child_id"], ed["parent_id"]
        if cid not in pos or pid_e not in pos:
            continue
        cx0, cy0, cw, ch = pos[cid]
        px0, py0, pw, ph = pos[pid_e]
        x_start = cx0 + cw
        y_start = cy0 + ch / 2.0
        x_end = px0
        y_end = py0 + ph / 2.0
        is_adopt = bool(ed.get("is_adoptive"))
        if is_adopt:
            has_any_adoptive = True
            adoptive_y_targets.setdefault(cid, []).append((x_start, y_start, y_end))
        x_mid = (x_start + x_end) / 2.0
        ls = (0, (4, 2.5)) if is_adopt else "-"
        col_l = RUST if is_adopt else "#334155"
        ax.plot([x_start, x_mid, x_mid, x_end], [y_start, y_start, y_end, y_end],
                color=col_l, lw=1.05, linestyle=ls, zorder=1)
        edge_records.append({"child_id": cid, "parent_id": pid_e, "is_adoptive": is_adopt, "linestyle": "dashed" if is_adopt else "solid"})

    # Place a SINGLE clean 'adoptive' pill on the vertical dashed branch below the fork (zero border/fork collision!)
    for cid, pts in adoptive_y_targets.items():
        cx0, cy0, cw, ch = pos[cid]
        x_start = cx0 + cw
        x_mid = x_start + gutter / 2.0
        y_start = cy0 + ch / 2.0
        ys_adopt = [p[2] for p in pts]
        # Midpoint between fork y_start and upper adoptive parent elbow
        y_pill = (y_start + max(ys_adopt)) / 2.0 if max(ys_adopt) < y_start else (y_start + min(ys_adopt)) / 2.0
        ax.text(x_mid, y_pill, "adoptive", ha="center", va="center",
                fontsize=4.6, color=RUST, fontweight="bold", family="DejaVu Sans",
                bbox=dict(boxstyle="round,pad=0.12", fc=CREAM, ec=RUST, lw=0.55), zorder=6)

    # Draw cards and collect layout metadata — NEVER silently drop surnames!
    text_artists = []
    card_records = []
    base_max_chars = 23 if fig_w >= 8.5 else 19
    base_name_fs = 6.3 if fig_w >= 8.5 else 5.6
    date_fs = 5.4 if fig_w >= 8.5 else 4.9

    branches_used = []
    for nd in nodes:
        if nd["id"] not in pos:
            continue
        x0, y0, w, h = pos[nd["id"]]
        br = nd["branch"]
        if br not in branches_used:
            branches_used.append(br)
        br_col = BRANCH_COLORS.get(br, NAVY)
        is_focal = (nd["generation"] == 0)
        fc = "#FFFFFF" if is_focal else "#FAF8F4"
        ec = NAVY if is_focal else "#B8AFA0"
        lw = 1.35 if is_focal else 0.75
        box_p = patches.FancyBboxPatch((x0, y0), w, h, boxstyle="round,pad=0.18,rounding_size=0.9",
                                       fc=fc, ec=ec, lw=lw, zorder=2)
        ax.add_patch(box_p)
        # Left branch accent bar
        ax.add_patch(patches.Rectangle((x0, y0 + 0.3), 0.95, h - 0.6, fc=br_col, ec="none", zorder=3))

        # Wrap full name cleanly WITHOUT dropping words (shrink font slightly for 3+ word Nordic names)
        full_nm = nd["full_name"]
        wrap_w = base_max_chars - (2 if (nd["has_bio"] and not is_focal) else 0)
        nm_fs = base_name_fs
        if len(full_nm) > wrap_w * 1.9:
            nm_fs = base_name_fs - 0.7
            wrap_w += 4
        nm_lines = textwrap.wrap(full_nm, width=max(12, wrap_w))
        if len(nm_lines) > 2:
            nm_fs = min(nm_fs, base_name_fs - 0.85)
            nm_lines = textwrap.wrap(full_nm, width=max(14, wrap_w + 5))
        nm_txt = "\n".join(nm_lines[:2]) if len(nm_lines) <= 2 else "\n".join(nm_lines[:3])
        y_nm = y0 + h * (0.66 if len(nm_lines) <= 2 else 0.68)
        t_nm = ax.text(x0 + 1.9, y_nm, nm_txt, ha="left", va="center",
                       fontsize=nm_fs, fontweight="bold", color=INK, family="DejaVu Sans",
                       linespacing=1.06, zorder=4)
        # Strict Living privacy masking (PED2) + clean unknown-death formatting
        date_str = "Living" if nd["is_living"] else _clean_span_for_card(nd["span"])
        t_dt = ax.text(x0 + 1.9, y0 + h * 0.21, date_str, ha="left", va="center",
                       fontsize=date_fs, style=("italic" if nd["is_living"] else "normal"),
                       color=MUTED, family="DejaVu Sans", zorder=4)
        text_artists.append((nd["id"], "name", nm_txt, t_nm, (x0, y0, x0 + w, y0 + h)))
        text_artists.append((nd["id"], "date", date_str, t_dt, (x0, y0, x0 + w, y0 + h)))

        if nd["has_bio"]:
            t_bg = ax.text(x0 + w - 0.6, y0 + h - 0.6, "Bio", ha="right", va="top",
                           fontsize=4.5, fontweight="bold", color="#FFFFFF", family="DejaVu Sans",
                           bbox=dict(boxstyle="round,pad=0.14", fc=NAVY, ec="none"), zorder=5)
            text_artists.append((nd["id"], "badge", "Bio", t_bg, (x0, y0, x0 + w, y0 + h)))

        card_records.append({
            "person_id": nd["id"],
            "generation": nd["generation"],
            "is_living": nd["is_living"],
            "has_bio_badge": bool(nd["has_bio"]),
            "rendered_name": nm_txt,
            "rendered_date": date_str,
            "data_box": [x0, y0, x0 + w, y0 + h],
        })

    # Footer legend: conditional Adoptive entry + explicit Branch color swatches!
    leg_ax = fig.add_axes([0.015, 0.01, 0.97, 0.065])
    leg_ax.set_facecolor(CREAM)
    leg_ax.set_xlim(0, 100)
    leg_ax.set_ylim(0, 10)
    leg_ax.axis("off")

    cur_x = 1.5
    leg_ax.plot([cur_x, cur_x + 3.2], [5, 5], color="#334155", lw=1.2)
    leg_ax.text(cur_x + 4.0, 5, "Biological parent", va="center", fontsize=5.8, color=MUTED, family="DejaVu Sans")
    cur_x += 19.5

    if has_any_adoptive:
        leg_ax.plot([cur_x, cur_x + 3.2], [5, 5], color=RUST, lw=1.2, linestyle=(0, (4, 2.5)))
        leg_ax.text(cur_x + 4.0, 5, "Adoptive parent", va="center", fontsize=5.8, color=MUTED, family="DejaVu Sans")
        cur_x += 18.5

    leg_ax.text(cur_x + 1.5, 5, "Bio", ha="center", va="center", fontsize=4.8, fontweight="bold", color="#FFFFFF",
                bbox=dict(boxstyle="round,pad=0.16", fc=NAVY, ec="none"))
    leg_ax.text(cur_x + 4.2, 5, "Full biography in Section 4", va="center", fontsize=5.8, color=MUTED, family="DejaVu Sans")
    cur_x += 25.0

    # Branch accent-bar swatches
    for br in branches_used[:4]:
        bc = BRANCH_COLORS.get(br, NAVY)
        bl = BRANCH_LABELS.get(br, br.replace("_", " ").title())
        leg_ax.add_patch(patches.Rectangle((cur_x, 2.2), 1.0, 5.6, fc=bc, ec="none"))
        leg_ax.text(cur_x + 1.8, 5, f"{bl} branch", va="center", fontsize=5.6, color=MUTED, family="DejaVu Sans")
        cur_x += max(12.5, len(bl) * 0.95 + 8.5)

    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    W_px, H_px = int(fig.get_figwidth() * fig.dpi), int(fig.get_figheight() * fig.dpi)

    def _data_to_px(x0, y0, x1, y1):
        p0 = ax.transData.transform((x0, y0))
        p1 = ax.transData.transform((x1, y1))
        return [round(float(p0[0]), 1), round(float(p0[1]), 1), round(float(p1[0]), 1), round(float(p1[1]), 1)]

    for cr in card_records:
        cr["card_bbox_px"] = _data_to_px(*cr["data_box"])
    text_boxes_out = []
    for pid_t, kind_t, txt_s, artist, cbox in text_artists:
        bb = artist.get_window_extent(renderer=renderer)
        text_boxes_out.append({
            "person_id": pid_t,
            "kind": kind_t,
            "text": txt_s,
            "bbox_px": [round(float(bb.x0), 1), round(float(bb.y0), 1), round(float(bb.x1), 1), round(float(bb.y1), 1)],
            "card_bbox_px": _data_to_px(*cbox),
        })

    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)

    sidecar = out_png.with_suffix(".layout.json")
    sidecar.write_text(json.dumps({
        "chart": out_png.name,
        "fig_size_px": [W_px, H_px],
        "cards": card_records,
        "edges": edge_records,
        "text_bboxes": text_boxes_out,
    }, indent=2), encoding="utf-8")


# ── SEGMENT 3: MULTI-GENERATION MIGRATION ATLAS (Overview + Dual Detail Inset) ──
def _arc_control_point(x1: float, y1: float, x2: float, y2: float, bow: float) -> tuple[float, float]:
    mx, my = (x1 + x2) / 2.0, (y1 + y2) / 2.0
    dx, dy = x2 - x1, y2 - y1
    return mx - dy * bow, my + dx * bow


def _quad_bezier_bounds(x1: float, y1: float, cx: float, cy: float, x2: float, y2: float) -> tuple[float, float, float, float]:
    def _extrema_1d(p0, pc, p2):
        vals = [p0, p2]
        denom = p0 - 2.0 * pc + p2
        if abs(denom) > 1e-9:
            t = (p0 - pc) / denom
            if 0.0 < t < 1.0:
                vals.append((1 - t) ** 2 * p0 + 2 * (1 - t) * t * pc + t ** 2 * p2)
        return min(vals), max(vals)
    bx0, bx1 = _extrema_1d(x1, cx, x2)
    by0, by1 = _extrema_1d(y1, cy, y2)
    return bx0, bx1, by0, by1


def _choose_arc_bow(x1: float, y1: float, x2: float, y2: float, idx_a: int) -> float:
    """Dampen bow on long transatlantic chords and curve high-latitude northern arcs gently southward."""
    dist = math.hypot(x2 - x1, y2 - y1)
    mag = 0.072 if dist > 55.0 else (0.095 if dist > 25.0 else 0.13)
    if dist > 45.0 and max(y1, y2) > 55.0:
        # Ensure control point bows gently southward over mid-Atlantic so arcs never hit the top neatline!
        bow = mag if (x2 - x1) < 0 else -mag
        return bow * (0.65 + 0.22 * (idx_a % 3))
    return mag if idx_a % 2 == 0 else -mag


def _plot_curved_arc(ax, x1, y1, x2, y2, color, lw, bow=0.12):
    cx, cy = _arc_control_point(x1, y1, x2, y2, bow)
    dist = math.hypot(x2 - x1, y2 - y1)
    verts = [(x1, y1), (cx, cy), (x2, y2)]
    codes = [MplPath.MOVETO, MplPath.CURVE3, MplPath.CURVE3]
    path = MplPath(verts, codes)
    ax.add_patch(patches.PathPatch(path, facecolor="none", edgecolor="#FFFFFF", lw=lw + 0.95, alpha=0.65, zorder=4))
    ax.add_patch(patches.PathPatch(path, facecolor="none", edgecolor=color, lw=lw, alpha=0.84, zorder=5))
    # Skip arrowheads on tiny local hops (<4 deg) to keep dense clusters crisp
    if dist >= 4.0:
        t = 0.56
        px = (1 - t) ** 2 * x1 + 2 * (1 - t) * t * cx + t ** 2 * x2
        py = (1 - t) ** 2 * y1 + 2 * (1 - t) * t * cy + t ** 2 * y2
        tx = 2 * (1 - t) * (cx - x1) + 2 * t * (x2 - cx)
        ty = 2 * (1 - t) * (cy - y1) + 2 * t * (y2 - cy)
        nrm = math.hypot(tx, ty) or 1.0
        ax.annotate("", xy=(px + tx / nrm * 0.01, py + ty / nrm * 0.01), xytext=(px, py),
                    arrowprops=dict(arrowstyle="-|>", color=color, lw=0.75, mutation_scale=6.5), zorder=6)


def _select_stratified_arcs(arcs: list[dict], hub_by_id: dict[str, dict], max_arcs: int = 16) -> list[dict]:
    """Ensure all 4 generation eras shine (never collapsed into uniform navy) and deduplicate parallel corridors."""
    valid = [dict(a) for a in arcs if a["from_id"] in hub_by_id and a["to_id"] in hub_by_id]
    if not valid:
        return []
    # Re-bucket by origin hub median_gen quartile if collapsed into <=2 buckets
    buckets_present = {a["gen_bucket"] for a in valid}
    if len(buckets_present) <= 2:
        gens = sorted({hub_by_id[a["from_id"]]["median_gen"] for a in valid})
        g_lo, g_hi = gens[0], max(gens[-1], gens[0] + 1)
        for a in valid:
            g = hub_by_id[a["from_id"]]["median_gen"]
            frac = (g - g_lo) / (g_hi - g_lo)
            a["gen_bucket"] = 1 if frac < 0.25 else (2 if frac < 0.50 else (3 if frac < 0.75 else 4))

    merged = []
    for a in sorted(valid, key=lambda x: -x["weight"]):
        ha, hb = hub_by_id[a["from_id"]], hub_by_id[a["to_id"]]
        dup = False
        for m in merged:
            if m["gen_bucket"] != a["gen_bucket"]:
                continue
            ma, mb = hub_by_id[m["from_id"]], hub_by_id[m["to_id"]]
            if math.hypot(ha["lng"] - ma["lng"], ha["lat"] - ma["lat"]) < 2.5 and \
               math.hypot(hb["lng"] - mb["lng"], hb["lat"] - mb["lat"]) < 2.5:
                m["weight"] += a["weight"]
                dup = True
                break
        if not dup:
            merged.append(a)

    picked, seen = [], set()
    for gb in (1, 2, 3, 4):
        for a in sorted([x for x in merged if x["gen_bucket"] == gb], key=lambda x: -x["weight"])[:4]:
            key = (a["from_id"], a["to_id"], a["gen_bucket"])
            if key not in seen:
                picked.append(a)
                seen.add(key)
    for a in sorted(merged, key=lambda x: -x["weight"]):
        if len(picked) >= max_arcs:
            break
        key = (a["from_id"], a["to_id"], a["gen_bucket"])
        if key not in seen:
            picked.append(a)
            seen.add(key)
    # Draw Modern (4) first, Founders (1) last on top
    picked.sort(key=lambda x: (-x["gen_bucket"], x["weight"]))
    return picked


def _draw_scale_bar_and_north(ax, x0, x1, y0, y1, lat_mid: float, is_projected_m: bool = False,
                              hubs: list[dict] | None = None, has_off_map_tl: bool = False):
    """Draw accurate checkerboard scale bar in an empty bottom slot + clean north arrow, returning display-px bboxes."""
    span_x = x1 - x0
    span_y = y1 - y0
    cos_m = max(0.25, math.cos(math.radians(lat_mid)))
    nice = [25, 50, 100, 200, 250, 500, 1000, 1500, 2000]

    def _mi_to_dx(mi):
        return (mi * 1609.34) if is_projected_m else (mi / (69.17 * cos_m))

    valid_nice = [v for v in nice if _mi_to_dx(v) <= span_x * 0.22]
    chosen_mi = max(valid_nice) if valid_nice else nice[0]
    bar_dx = _mi_to_dx(chosen_mi)

    # Pick emptiest bottom slot for scale bar (never sit over Baja/Mexico hubs!)
    cand_xs = [x0 + span_x * 0.035, x0 + span_x * 0.36, x0 + span_x * 0.56]
    sb_y = y0 + span_y * 0.055
    bar_h = span_y * 0.022
    best_x = cand_xs[0]
    if hubs:
        best_hits = 10**9
        for cx_cand in cand_xs:
            bx0_c, bx1_c = cx_cand - span_x * 0.02, cx_cand + bar_dx + span_x * 0.04
            by0_c, by1_c = sb_y - span_y * 0.04, sb_y + bar_h + span_y * 0.05
            hits = sum(1 for h in hubs if bx0_c <= h["lng"] <= bx1_c and by0_c <= h["lat"] <= by1_c)
            if hits < best_hits:
                best_hits = hits
                best_x = cx_cand
                if hits == 0:
                    break
    sb_x = best_x

    ax.add_patch(patches.Rectangle((sb_x - span_x * 0.012, sb_y - span_y * 0.036),
                                   bar_dx + span_x * 0.048, bar_h + span_y * 0.056,
                                   fc=CREAM, ec=RULE, lw=0.45, alpha=0.92, zorder=8))
    ax.add_patch(patches.Rectangle((sb_x, sb_y), bar_dx / 2.0, bar_h, fc=NAVY, ec=NAVY, lw=0.4, zorder=9))
    ax.add_patch(patches.Rectangle((sb_x + bar_dx / 2.0, sb_y), bar_dx / 2.0, bar_h, fc="#FFFFFF", ec=NAVY, lw=0.4, zorder=9))
    ax.text(sb_x, sb_y - span_y * 0.008, "0", ha="left", va="top", fontsize=5.0, fontweight="bold", color=INK, family="DejaVu Sans", zorder=9)
    ax.text(sb_x + bar_dx, sb_y - span_y * 0.008, f"{chosen_mi:,} mi", ha="right", va="top", fontsize=5.0, fontweight="bold", color=INK, family="DejaVu Sans", zorder=9)

    # North arrow: top-left if Finland/Europe is on right edge (x1 > 15), shifted below Off-map pill if present
    if x1 > 15.0:
        nx = x0 + span_x * 0.045
        ny_top = y1 - span_y * (0.145 if has_off_map_tl else 0.055)
        ny_bot = ny_top - span_y * 0.095
    else:
        nx = x1 - span_x * 0.045
        ny_top = y1 - span_y * 0.055
        ny_bot = y1 - span_y * 0.150
    ax.annotate("", xy=(nx, ny_top), xytext=(nx, ny_bot),
                arrowprops=dict(arrowstyle="-|>", color=NAVY, lw=1.1, mutation_scale=8.5), zorder=9)
    ax.text(nx, ny_bot - span_y * 0.012, "N", ha="center", va="top", fontsize=5.5, fontweight="bold", color=NAVY, family="DejaVu Sans", zorder=9)

    p_sb0 = ax.transData.transform((sb_x - span_x * 0.012, sb_y - span_y * 0.036))
    p_sb1 = ax.transData.transform((sb_x + bar_dx + span_x * 0.036, sb_y + bar_h + span_y * 0.02))
    p_na0 = ax.transData.transform((nx - span_x * 0.028, ny_bot - span_y * 0.05))
    p_na1 = ax.transData.transform((nx + span_x * 0.028, ny_top + span_y * 0.02))
    return (
        [round(float(p_sb0[0]), 1), round(float(p_sb0[1]), 1), round(float(p_sb1[0]), 1), round(float(p_sb1[1]), 1)],
        [round(float(p_na0[0]), 1), round(float(p_na0[1]), 1), round(float(p_na1[0]), 1), round(float(p_na1[1]), 1)],
    )


def _place_collision_free_labels(ax, renderer, hubs: list[dict], candidates: list[dict], obstacles: list,
                                 fontsize: float = 5.4, dpi: int = 300, max_labels: int = 8) -> list[dict]:
    """Place hub labels with true 300-DPI dot radii obstacles + hairline leaders for dense clusters."""
    pt_to_px = dpi / 72.0
    ax_bb = ax.get_window_extent(renderer=renderer)
    obs = list(obstacles)

    # True pixel radius for EVERY hub dot + 2.8pt halo
    for h in hubs:
        sz = 18 + 16 * math.sqrt(max(1, h["unique_people"]))
        r_px = math.sqrt(sz / math.pi) * pt_to_px + 1.4 * pt_to_px
        hp = ax.transData.transform((h["lng"], h["lat"]))
        obs.append(shapely_box(hp[0] - r_px, hp[1] - r_px, hp[0] + r_px, hp[1] + r_px))

    pt_offsets = [
        (7, 5), (7, -6), (-7, 5), (-7, -6),
        (0, 9), (0, -10), (12, 0), (-12, 0),
        (16, 12), (-16, 12), (16, -13), (-16, -13),
        (26, 18), (-26, 18), (26, -19), (-26, -19),
        (38, 14), (-38, 14), (38, -16), (-38, -16),
        (46, 26), (-46, 26), (46, -26), (-46, -26),
        (58, 8), (-58, 8), (0, 34), (0, -34),
        (62, 22), (-62, 22), (62, -22), (-62, -22),
    ]

    placed = []
    for h in candidates:
        if len(placed) >= max_labels:
            break
        # Skip generic state-centroid hubs (e.g. "Michigan") when finer local hubs sit within 2.5 deg
        if h.get("place_type") in ("state", "province", "country") or h["short_name"] in ("Michigan", "Minnesota", "Indiana", "Illinois", "Kentucky", "Ohio", "Sweden", "Finland"):
            if any(o["place_id"] != h["place_id"] and math.hypot(o["lng"] - h["lng"], o["lat"] - h["lat"]) < 2.5 for o in hubs):
                continue
        hp = ax.transData.transform((h["lng"], h["lat"]))
        lbl = h["short_name"]
        for ox_pt, oy_pt in pt_offsets:
            ox, oy = ox_pt * pt_to_px, oy_pt * pt_to_px
            ha_a = "left" if ox_pt > 0 else ("right" if ox_pt < 0 else "center")
            va_a = "bottom" if oy_pt > 0 else ("top" if oy_pt < 0 else "center")
            tx_d, ty_d = ax.transData.inverted().transform((hp[0] + ox, hp[1] + oy))
            needs_leader = math.hypot(ox_pt, oy_pt) >= 13.0
            # Measure ONLY the pure text box via ax.text() so arrow tip inside dot never triggers false collision!
            t_art = ax.text(
                tx_d, ty_d, lbl, ha=ha_a, va=va_a, fontsize=fontsize, fontweight="bold",
                color=INK, family="DejaVu Sans",
                bbox=dict(boxstyle="round,pad=0.14", fc=CREAM, ec=(RULE if needs_leader else "none"),
                          lw=(0.35 if needs_leader else 0.0), alpha=(0.92 if needs_leader else 0.88)),
                zorder=11,
            )
            bb = t_art.get_window_extent(renderer=renderer)
            cand = shapely_box(bb.x0 - 2.0 * pt_to_px, bb.y0 - 1.8 * pt_to_px,
                               bb.x1 + 2.0 * pt_to_px, bb.y1 + 1.8 * pt_to_px)
            in_bounds = (bb.x0 >= ax_bb.x0 + 4 * pt_to_px and bb.x1 <= ax_bb.x1 - 4 * pt_to_px and
                         bb.y0 >= ax_bb.y0 + 4 * pt_to_px and bb.y1 <= ax_bb.y1 - 4 * pt_to_px)
            if in_bounds and not any(cand.intersects(ob) for ob in obs):
                if needs_leader:
                    ax.annotate(
                        "", xy=(h["lng"], h["lat"]), xytext=(tx_d, ty_d),
                        arrowprops=dict(arrowstyle="-", color=MUTED, lw=0.55, alpha=0.78, shrinkA=2, shrinkB=3),
                        zorder=10,
                    )
                obs.append(cand)
                placed.append({"text": lbl, "bbox_px": [round(bb.x0, 1), round(bb.y0, 1), round(bb.x1, 1), round(bb.y1, 1)]})
                break
            t_art.remove()
    return placed


def render_migration_atlas(book: dict, out_overview: Path, out_insets: Path,
                           gdf_countries, gdf_states, gdf_lakes,
                           fig_w: float = 7.0, fig_h: float = 3.65) -> None:
    atlas = book["atlas"]
    hubs = atlas["hubs"]
    outliers = atlas.get("off_map_outliers") or atlas.get("outliers") or []
    arcs = atlas["arcs"]
    for _h in hubs:
        if "gen_bucket" not in _h:
            _h["gen_bucket"] = min(4, max(1, (int(_h.get("median_gen", 4)) + 1) // 2))
    hub_by_id = {h["place_id"]: h for h in hubs}

    # ── 1) OVERVIEW MAP (Zero clipping: Bézier-aware extent + EXPAND-ONLY aspect snap!) ──
    selected_arcs = _select_stratified_arcs(arcs, hub_by_id, max_arcs=16)
    xs_all = [h["lng"] for h in hubs]
    ys_all = [h["lat"] for h in hubs]
    arc_geoms = []
    for idx_a, arc in enumerate(selected_arcs):
        ha, hb = hub_by_id[arc["from_id"]], hub_by_id[arc["to_id"]]
        bow = _choose_arc_bow(ha["lng"], ha["lat"], hb["lng"], hb["lat"], idx_a)
        cx, cy = _arc_control_point(ha["lng"], ha["lat"], hb["lng"], hb["lat"], bow)
        bx0, bx1, by0, by1 = _quad_bezier_bounds(ha["lng"], ha["lat"], cx, cy, hb["lng"], hb["lat"])
        xs_all.extend([bx0, bx1])
        ys_all.extend([by0, by1])
        arc_geoms.append((arc, ha, hb, bow))

    lo_x, hi_x = min(xs_all), max(xs_all)
    lo_y, hi_y = min(ys_all), max(ys_all)
    pad_x = max(5.0, (hi_x - lo_x) * 0.055)
    pad_y = max(5.0, (hi_y - lo_y) * 0.13)
    x0, x1 = max(-175.0, lo_x - pad_x), min(175.0, hi_x + pad_x)
    y0, y1 = max(-58.0, lo_y - pad_y), min(76.0, hi_y + pad_y)

    # EXPAND-ONLY aspect snap — NEVER shrink either axis!
    lat_mid = (y0 + y1) / 2.0
    cos_lat = max(0.35, math.cos(math.radians(lat_mid)))
    ax_aspect = (fig_w * 0.97) / (fig_h * 0.96)
    cur_w = (x1 - x0) * cos_lat
    cur_h = (y1 - y0)
    if cur_w / max(1e-6, cur_h) < ax_aspect:
        need_dx = (cur_h * ax_aspect) / cos_lat
        cx = (x0 + x1) / 2.0
        x0, x1 = cx - need_dx / 2.0, cx + need_dx / 2.0
    else:
        need_dy = cur_w / ax_aspect
        cy = (y0 + y1) / 2.0
        y0, y1 = cy - need_dy / 2.0, cy + need_dy / 2.0

    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.015, 0.02, 0.97, 0.96])
    ax.set_facecolor(WATER)
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)

    gdf_countries.plot(ax=ax, color=LAND, edgecolor="#B8AFA0", linewidth=0.55, aspect=None, zorder=1)
    gdf_states.plot(ax=ax, color="none", edgecolor="#D4CCB9", linewidth=0.35, linestyle="--", aspect=None, zorder=2)
    gdf_lakes.plot(ax=ax, color=WATER, edgecolor="#9EB8CC", linewidth=0.35, aspect=None, zorder=3)
    ax.set_aspect("auto")

    # Draw stratified generation-coded curved migration arcs
    for arc, ha, hb, bow in arc_geoms:
        col = GEN_COLORS.get(arc["gen_bucket"], NAVY)
        lw = min(2.0, 0.8 + 0.36 * math.log2(1 + arc["weight"]))
        _plot_curved_arc(ax, ha["lng"], ha["lat"], hb["lng"], hb["lat"], col, lw, bow=bow)

    # Draw graduated hub circles (older generations higher zorder so Founders aren't buried!)
    for h in sorted(hubs, key=lambda x: (-x["gen_bucket"], -x["event_count"])):
        col = GEN_COLORS.get(h["gen_bucket"], NAVY)
        sz = 18 + 16 * math.sqrt(max(1, h["unique_people"]))
        ax.scatter(h["lng"], h["lat"], s=sz, color=col, edgecolor="#FFFFFF", linewidth=0.85, zorder=7)

    # Legend in bottom-right
    leg_handles = [
        plt.Line2D([0], [0], marker="o", color="none", markerfacecolor=GEN_COLORS[1], markeredgecolor="#FFFFFF", markersize=5.2, label="Founders (Gen 1–2)"),
        plt.Line2D([0], [0], marker="o", color="none", markerfacecolor=GEN_COLORS[2], markeredgecolor="#FFFFFF", markersize=5.2, label="Expansion (Gen 3–4)"),
        plt.Line2D([0], [0], marker="o", color="none", markerfacecolor=GEN_COLORS[3], markeredgecolor="#FFFFFF", markersize=5.2, label="Settlement (Gen 5–6)"),
        plt.Line2D([0], [0], marker="o", color="none", markerfacecolor=GEN_COLORS[4], markeredgecolor="#FFFFFF", markersize=5.2, label="Modern (Gen 7+)"),
    ]
    leg = ax.legend(handles=leg_handles, loc="lower right", frameon=True, facecolor=CREAM,
                    edgecolor=RULE, framealpha=0.94, fontsize=5.2, borderpad=0.45, handletextpad=0.35)
    leg.set_zorder(10)

    has_off_map = bool(outliers)
    off_map_artist = None
    if has_off_map:
        otxt = "Off-map: " + ", ".join(f"{o['short_name']} ({o['event_count']} ev.)" for o in outliers[:3])
        off_map_artist = ax.text(
            x0 + (x1 - x0) * 0.022, y1 - (y1 - y0) * 0.032, otxt, ha="left", va="top",
            fontsize=4.9, style="italic", color=MUTED, family="DejaVu Sans",
            bbox=dict(boxstyle="round,pad=0.22", fc=CREAM, ec=RULE, lw=0.45, alpha=0.94), zorder=10,
        )

    sb_px, na_px = _draw_scale_bar_and_north(ax, x0, x1, y0, y1, lat_mid, hubs=hubs, has_off_map_tl=has_off_map)

    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    leg_bb = leg.get_window_extent(renderer=renderer)
    obstacles = [
        shapely_box(*sb_px),
        shapely_box(*na_px),
        shapely_box(leg_bb.x0 - 4, leg_bb.y0 - 4, leg_bb.x1 + 4, leg_bb.y1 + 4),
    ]
    if off_map_artist is not None:
        obb = off_map_artist.get_window_extent(renderer=renderer)
        obstacles.append(shapely_box(obb.x0 - 4, obb.y0 - 4, obb.x1 + 4, obb.y1 + 4))
    # Sample curved arc interiors into obstacle mask so hub labels clear transatlantic/regional arcs
    for _, _ha, _hb, _bw in arc_geoms:
        _cx, _cy = _arc_control_point(_ha["lng"], _ha["lat"], _hb["lng"], _hb["lat"], _bw)
        for _t in (0.18, 0.32, 0.50, 0.68, 0.82):
            _px = (1 - _t) ** 2 * _ha["lng"] + 2 * (1 - _t) * _t * _cx + _t ** 2 * _hb["lng"]
            _py = (1 - _t) ** 2 * _ha["lat"] + 2 * (1 - _t) * _t * _cy + _t ** 2 * _hb["lat"]
            _dp = ax.transData.transform((_px, _py))
            obstacles.append(shapely_box(_dp[0] - 5, _dp[1] - 5, _dp[0] + 5, _dp[1] + 5))

    placed_labels = _place_collision_free_labels(ax, renderer, hubs, hubs[:16], obstacles, fontsize=5.5, dpi=300, max_labels=8)

    for sp in ax.spines.values():
        sp.set_edgecolor(RULE)
        sp.set_linewidth(0.7)
    ax.set_xticks([])
    ax.set_yticks([])
    fig.canvas.draw()
    ax_bb = ax.get_window_extent(renderer=renderer)
    W_px, H_px = int(fig.get_figwidth() * fig.dpi), int(fig.get_figheight() * fig.dpi)
    fig.savefig(out_overview, dpi=300, facecolor=CREAM)
    plt.close(fig)

    out_overview.with_suffix(".atlas_meta.json").write_text(json.dumps({
        "chart": out_overview.name,
        "fig_size_px": [W_px, H_px],
        "axes_bboxes_px": [[round(ax_bb.x0, 1), round(ax_bb.y0, 1), round(ax_bb.x1, 1), round(ax_bb.y1, 1)]],
        "extent_deg": [round(x1 - x0, 2), round(y1 - y0, 2)],
        "xlim": [round(x0, 2), round(x1, 2)],
        "ylim": [round(y0, 2), round(y1, 2)],
        "scale_bar_px": sb_px,
        "north_arrow_px": na_px,
        "labels": placed_labels,
    }, indent=2), encoding="utf-8")

    # ── 2) DUAL REGIONAL DETAIL INSET MAP (True cos(lat) aspect ratio + collision-free labels!) ──
    eu_hubs = [h for h in hubs if h["lng"] > -20]
    na_hubs = [h for h in hubs if h["lng"] <= -20]
    na_core = [h for h in na_hubs if -105 <= h["lng"] <= -65 and h["lat"] >= 34.0] or na_hubs
    eu_core = eu_hubs if eu_hubs else na_hubs[:max(1, len(na_hubs) // 2)]
    panels = [
        ("HOMELAND CLUSTER (EUROPE)" if eu_hubs else "EASTERN CORRIDOR", eu_core),
        ("NORTH AMERICAN CORE", na_core),
    ]

    in_h = 2.55 if fig_w >= 8.0 else 2.55
    fig2 = plt.figure(figsize=(fig_w, in_h), dpi=300, facecolor=CREAM)
    inset_aspect = (fig_w * 0.475) / (in_h * 0.84)
    for idx_p, (ptitle, phubs) in enumerate(panels):
        ax2 = fig2.add_axes([0.015 + idx_p * 0.495, 0.095, 0.475, 0.79])
        ax2.set_facecolor(WATER)
        if phubs:
            lx0, lx1 = min(h["lng"] for h in phubs), max(h["lng"] for h in phubs)
            ly0, ly1 = min(h["lat"] for h in phubs), max(h["lat"] for h in phubs)
            dx_p = max(4.5, (lx1 - lx0) * 0.24)
            dy_p = max(2.8, (ly1 - ly0) * 0.26)
            ix0, ix1 = lx0 - dx_p, lx1 + dx_p
            iy0, iy1 = ly0 - dy_p, ly1 + dy_p
            # EXPAND-ONLY true cos(lat) aspect snap so UK & Scandinavia are NEVER distorted!
            imid = (iy0 + iy1) / 2.0
            icos = max(0.32, math.cos(math.radians(imid)))
            icw = (ix1 - ix0) * icos
            ich = (iy1 - iy0)
            if icw / max(1e-6, ich) < inset_aspect:
                need_dx = (ich * inset_aspect) / icos
                icx = (ix0 + ix1) / 2.0
                ix0, ix1 = icx - need_dx / 2.0, icx + need_dx / 2.0
            else:
                need_dy = icw / inset_aspect
                icy = (iy0 + iy1) / 2.0
                iy0, iy1 = icy - need_dy / 2.0, icy + need_dy / 2.0

            ax2.set_xlim(ix0, ix1)
            ax2.set_ylim(iy0, iy1)
            gdf_countries.plot(ax=ax2, color=LAND, edgecolor="#B8AFA0", linewidth=0.55, aspect=None, zorder=1)
            gdf_states.plot(ax=ax2, color="none", edgecolor="#D4CCB9", linewidth=0.38, linestyle="--", aspect=None, zorder=2)
            gdf_lakes.plot(ax=ax2, color=WATER, edgecolor="#9EB8CC", linewidth=0.35, aspect=None, zorder=3)
            ax2.set_aspect("auto")
            import matplotlib.patheffects as _pe2
            for _ilbl, _ilon, _ilat in [("MN", -95.2, 47.4), ("MI", -86.6, 46.3), ("WI", -89.9, 45.1), ("OH", -82.8, 40.3), ("NY", -75.2, 43.1), ("IA", -94.0, 42.1), ("IL", -89.2, 40.1), ("SWEDEN", 15.2, 62.2), ("FINLAND", 28.2, 61.6)]:
                if ix0 + (ix1 - ix0) * 0.06 < _ilon < ix1 - (ix1 - ix0) * 0.06 and iy0 + (iy1 - iy0) * 0.08 < _ilat < iy1 - (iy1 - iy0) * 0.08:
                    ax2.text(_ilon, _ilat, _ilbl, fontsize=5.0, fontweight="bold", color="#8A8273", alpha=0.74, ha="center", va="center", family="DejaVu Sans", path_effects=[_pe2.withStroke(linewidth=1.6, foreground=LAND)], zorder=2)

            for h in sorted(phubs, key=lambda x: (-x["gen_bucket"], -x["event_count"])):
                col = GEN_COLORS.get(h["gen_bucket"], NAVY)
                sz = 20 + 16 * math.sqrt(max(1, h["unique_people"]))
                ax2.scatter(h["lng"], h["lat"], s=sz, color=col, edgecolor="#FFFFFF", linewidth=0.85, zorder=6)

            sb2_px, na2_px = _draw_scale_bar_and_north(ax2, ix0, ix1, iy0, iy1, imid, hubs=phubs)
            fig2.canvas.draw()
            r2 = fig2.canvas.get_renderer()
            obs2 = [shapely_box(*sb2_px), shapely_box(*na2_px)]
            _place_collision_free_labels(ax2, r2, phubs, phubs[:12], obs2, fontsize=5.1, dpi=300, max_labels=6)

        ax2.set_title(ptitle, fontsize=6.2, fontweight="bold", color=NAVY, family="DejaVu Sans", pad=3.5)
        for sp in ax2.spines.values():
            sp.set_edgecolor(RULE)
            sp.set_linewidth(0.6)
        ax2.set_xticks([])
        ax2.set_yticks([])

    _leg_in = fig2.add_axes([0.015, 0.008, 0.97, 0.072])
    _leg_in.set_facecolor(CREAM)
    _leg_in.set_xlim(0, 100); _leg_in.set_ylim(0, 10); _leg_in.axis("off")
    _era_k = [(1, "Founders (Gen 1–2)"), (2, "Expansion (Gen 3–4)"), (3, "Settlement (Gen 5–6)"), (4, "Modern (Gen 7+)")]
    for _ki, (_gb, _gl) in enumerate(_era_k):
        _kx = 6.0 + _ki * 23.5
        _leg_in.scatter([_kx], [5.0], s=18, color=GEN_COLORS[_gb], edgecolor="#FFFFFF", lw=0.5)
        _leg_in.text(_kx + 1.8, 5.0, _gl, va="center", ha="left", fontsize=5.2, color=MUTED, family="DejaVu Sans")
    fig2.savefig(out_insets, dpi=300, facecolor=CREAM)
    plt.close(fig2)


# ── SEGMENT 3b: PARALLEL DOUBLE-TRACK HISTORICAL TIMELINE ──
def render_parallel_timeline(book: dict, out_png: Path, fig_w: float = 7.0, fig_h: float = 2.65) -> None:
    tl = book.get("timeline") or book["atlas"]
    milestones = tl.get("milestones") or []
    eras = tl.get("eras") or tl.get("context_eras") or []
    all_yrs_tl = [m["year"] for m in milestones] + [e["start"] for e in eras] + [e["end"] for e in eras]
    lo_y = tl.get("min_year") or (min(all_yrs_tl) - 10 if all_yrs_tl else book.get("year_min", 1700))
    hi_y = tl.get("max_year") or (max(all_yrs_tl) + 10 if all_yrs_tl else book.get("year_max", 2000))

    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.015, 0.08, 0.97, 0.89])
    ax.set_facecolor(CREAM)
    ax.set_xlim(lo_y, hi_y)
    ax.set_ylim(-1.05, 1.08)
    ax.axis("off")

    # Central horizontal spine
    ax.plot([lo_y, hi_y], [0, 0], color=NAVY, lw=1.4, zorder=3)
    # Track headers + inline compact generation key in top-right (self-contained on Landscape p.5!)
    ax.text(lo_y + (hi_y - lo_y) * 0.005, 1.02, "FAMILY GENERATIONAL MILESTONES", ha="left", va="top",
            fontsize=5.8, fontweight="bold", color=NAVY, family="DejaVu Sans")
    key_items = [(1, "Gen 1–2"), (2, "Gen 3–4"), (3, "Gen 5–6"), (4, "Gen 7+")]
    kx_end = hi_y - (hi_y - lo_y) * 0.005
    step_k = (hi_y - lo_y) * 0.105
    for idx_k, (gb, glbl) in enumerate(reversed(key_items)):
        kx = kx_end - idx_k * step_k
        ax.scatter([kx - step_k * 0.68], [0.985], s=14, color=GEN_COLORS[gb], edgecolor="#FFFFFF", lw=0.4, zorder=9)
        ax.text(kx - step_k * 0.58, 0.985, glbl, ha="left", va="center", fontsize=4.7, color=MUTED, family="DejaVu Sans", zorder=9)

    ax.text(lo_y + (hi_y - lo_y) * 0.005, -0.08, "HISTORICAL CONTEXT ERAS", ha="left", va="top",
            fontsize=5.8, fontweight="bold", color=RUST, family="DejaVu Sans")

    # Century / 50-year ticks along bottom
    span = hi_y - lo_y
    step = 50 if span > 180 else (25 if span > 90 else 20)
    t_start = ((lo_y // step) + 1) * step
    for ty in range(t_start, hi_y, step):
        ax.plot([ty, ty], [-1.02, 0.92], color=RULE, lw=0.35, linestyle=":", zorder=1)
        ax.text(ty, -1.04, str(ty), ha="center", va="top", fontsize=5.5, color=MUTED, family="DejaVu Sans")

    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()

    # Top track: 3-tier non-overlapping milestone callouts
    tiers_y = [0.24, 0.52, 0.80]
    tier_boxes: list[list] = [[], [], []]
    placed_labels = []
    ax_bb = ax.get_window_extent(renderer=renderer)
    mid_y_span = lo_y + (hi_y - lo_y) * 0.68

    for m in milestones:
        yr = m["year"]
        col_m = GEN_COLORS.get(m["gen_bucket"], NAVY)
        parts_ml = m["label"].split("\n")
        lbl = f"{yr} · {parts_ml[0]}" + (f"\n{parts_ml[1]}" if len(parts_ml) > 1 and parts_ml[1] else "")
        ha_order = ["left", "right"] if yr < mid_y_span else ["right", "left"]
        placed_ok = False
        for ti, y_t in enumerate(tiers_y):
            for ha_t in ha_order:
                t_art = ax.text(yr, y_t, lbl, ha=ha_t, va="center", fontsize=4.9, color=INK, family="DejaVu Sans",
                                linespacing=1.08,
                                bbox=dict(boxstyle="round,pad=0.14", fc="#FFFFFF", ec=RULE, lw=0.4), zorder=8)
                bb = t_art.get_window_extent(renderer=renderer)
                cand = shapely_box(bb.x0 - 3, bb.y0 - 2, bb.x1 + 3, bb.y1 + 2)
                in_b = (bb.x0 >= ax_bb.x0 + 2 and bb.x1 <= ax_bb.x1 - 2)
                if in_b and not any(cand.intersects(o) for o in tier_boxes[ti]):
                    # Check if stem crosses a lower-tier box; if so, render subtle dotted stem
                    stem_p0 = ax.transData.transform((yr, 0.02))
                    stem_p1 = ax.transData.transform((yr, y_t - 0.06))
                    stem_box = shapely_box(stem_p0[0] - 1, stem_p0[1], stem_p1[0] + 1, stem_p1[1])
                    crosses_lower = any(stem_box.intersects(o) for lt in range(ti) for o in tier_boxes[lt])
                    tier_boxes[ti].append(cand)
                    ax.scatter(yr, 0.0, s=16, color=col_m, edgecolor="#FFFFFF", lw=0.6, zorder=5)
                    ax.plot([yr, yr], [0.02, y_t - 0.06], color=col_m, lw=0.65,
                            linestyle=(":" if crosses_lower else "-"), alpha=(0.55 if crosses_lower else 0.9), zorder=2)
                    placed_labels.append({"text": lbl.replace("\n", " "), "bbox_px": [round(bb.x0, 1), round(bb.y0, 1), round(bb.x1, 1), round(bb.y1, 1)]})
                    placed_ok = True
                    break
                else:
                    t_art.remove()
            if placed_ok:
                break

    # Bottom track: greedy 3-lane bar packing with interior labels on wide bars
    lanes_y = [-0.28, -0.54, -0.80]
    lane_boxes: list[list] = [[], [], []]
    for era in sorted(eras, key=lambda e: e["start"]):
        s_y, e_y = max(lo_y, era["start"]), min(hi_y, max(era["end"], era["start"] + 4))
        lbl_e = _short_lbl(era["title"], 26)
        for li, ly in enumerate(lanes_y):
            p0 = ax.transData.transform((s_y, ly - 0.09))
            p1 = ax.transData.transform((e_y, ly + 0.09))
            bar_box = shapely_box(p0[0] - 2, p0[1] - 2, p1[0] + 2, p1[1] + 2)
            if any(bar_box.intersects(o) for o in lane_boxes[li]):
                continue
            rect = patches.FancyBboxPatch((s_y, ly - 0.08), e_y - s_y, 0.16,
                                          boxstyle="round,pad=0.0", fc="#E8D9C5", ec=RUST, lw=0.5, zorder=4)
            ax.add_patch(rect)
            # Try centering label INSIDE wide bar first
            t_art = ax.text((s_y + e_y) / 2.0, ly, lbl_e, ha="center", va="center",
                            fontsize=4.9, color=RUST, fontweight="bold", family="DejaVu Sans", zorder=6)
            bb = t_art.get_window_extent(renderer=renderer)
            if bb.width + 10 > (p1[0] - p0[0]):
                t_art.set_position((e_y + (hi_y - lo_y) * 0.008, ly))
                t_art.set_ha("left")
                bb = t_art.get_window_extent(renderer=renderer)
                if bb.x1 > ax_bb.x1 - 4:
                    t_art.set_position((s_y - (hi_y - lo_y) * 0.008, ly))
                    t_art.set_ha("right")
                    bb = t_art.get_window_extent(renderer=renderer)
            lbl_box = shapely_box(bb.x0 - 2, bb.y0 - 1, bb.x1 + 2, bb.y1 + 1)
            if any(lbl_box.intersects(o) for o in lane_boxes[li]):
                rect.remove()
                t_art.remove()
                continue
            lane_boxes[li].append(bar_box.union(lbl_box))
            placed_labels.append({"text": lbl_e, "bbox_px": [round(bb.x0, 1), round(bb.y0, 1), round(bb.x1, 1), round(bb.y1, 1)]})
            break

    fig.canvas.draw()
    W_px, H_px = int(fig.get_figwidth() * fig.dpi), int(fig.get_figheight() * fig.dpi)
    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)

    out_png.with_suffix(".atlas_meta.json").write_text(json.dumps({
        "chart": out_png.name,
        "fig_size_px": [W_px, H_px],
        "axes_bboxes_px": [[round(ax_bb.x0, 1), round(ax_bb.y0, 1), round(ax_bb.x1, 1), round(ax_bb.y1, 1)]],
        "labels": placed_labels,
    }, indent=2), encoding="utf-8")


# ── SEGMENT 4: MINIATURE REGIONAL LOCATOR MAP FOR ANCHOR COMMUNITIES WITHOUT PHOTOS ──
def render_place_locator_map(place: dict, out_png: Path, gdf_countries, gdf_states, gdf_lakes,
                             fig_w: float = 3.2, fig_h: float = 2.0) -> bool:
    """Render a crisp parchment regional locator map for an anchor community without an archival photo."""
    lat, lng = place.get("lat"), place.get("lng")
    if lat is None or lng is None:
        return False
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.02, 0.03, 0.96, 0.94])
    ax.set_facecolor(WATER)

    cos_lat = max(0.35, math.cos(math.radians(lat)))
    dy = 3.2
    dx = (dy * (fig_w / fig_h)) / cos_lat
    x0, x1 = lng - dx / 2.0, lng + dx / 2.0
    y0, y1 = lat - dy / 2.0, lat + dy / 2.0
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)

    gdf_countries.plot(ax=ax, color=LAND, edgecolor="#B8AFA0", linewidth=0.6, aspect=None, zorder=1)
    gdf_states.plot(ax=ax, color="none", edgecolor="#C8BFA8", linewidth=0.5, linestyle="--", aspect=None, zorder=2)
    gdf_lakes.plot(ax=ax, color=WATER, edgecolor="#9EB8CC", linewidth=0.4, aspect=None, zorder=3)
    ax.set_aspect("auto")

    # Concentric archival locator target
    ax.scatter([lng], [lat], s=140, color=RUST, alpha=0.22, edgecolor=RUST, lw=0.8, zorder=6)
    ax.scatter([lng], [lat], s=36, color=RUST, edgecolor="#FFFFFF", lw=1.0, zorder=7)
    lbl = place.get("full_display") or place.get("name") or ""
    ax.text(lng, lat + dy * 0.11, lbl, ha="center", va="bottom", fontsize=6.4, fontweight="bold",
            color=NAVY, family="DejaVu Sans",
            bbox=dict(boxstyle="round,pad=0.2", fc=CREAM, ec=RULE, lw=0.45, alpha=0.94), zorder=9)

    _draw_scale_bar_and_north(ax, x0, x1, y0, y1, lat)
    for sp in ax.spines.values():
        sp.set_edgecolor(RULE)
        sp.set_linewidth(0.6)
    ax.set_xticks([])
    ax.set_yticks([])
    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)
    return True


# ── SEGMENT 5: SINGLE-PERSON BIOGRAPHY CHARTS (Timeline, Family Context, Route Map) ──
def _semantic_milestone_label(e: dict, full_name: str) -> str:
    """Build a crisp, grammatical 3-5 word milestone label without repeating subject's name or breaking syntax."""
    title = re.sub(r"\s+", " ", (e.get("title") or "")).strip()
    place = re.sub(r"\s+", " ", (e.get("place") or "")).strip()
    etype = (e.get("type") or "").strip().lower()
    # Rewrite "Marriage of <Subject> and <Spouse>" cleanly to "Married <Spouse>"
    m_mar = re.match(r"Marriage\s+of\s+(.+?)\s+and\s+(.+)", title, flags=re.I)
    if m_mar:
        p1, p2 = m_mar.group(1).strip(), m_mar.group(2).strip()
        other = p2 if full_name.split()[0].lower() in p1.lower() else p1
        title = f"Married {other}"
    else:
        for tok in [full_name, full_name.split()[0] + " " + full_name.split()[-1] if len(full_name.split()) >= 2 else ""]:
            if tok and len(tok) > 4:
                title = re.sub(re.escape(tok), "", title, flags=re.I).strip(" ·—-:,()")
        title = re.sub(r"^(?:of|for|to|in|at|on|and)\s+", "", title, flags=re.I).strip()
        title = re.sub(r"\s{2,}", " ", title)
    title = title.replace("Lutheran Bible Institute", "Lutheran Bible Inst.")
    title = re.sub(r"\s+Before\s+\d+.*$", "", title, flags=re.I)
    if len(title) < 4:
        # Synthesize crisp semantic label from event type + place
        type_map = {
            "census": "Census",
            "residence": "Resided",
            "marriage": "Marriage",
            "military": "Military service",
            "immigration": "Emigration / arrival",
            "occupation": "Career milestone",
            "education": "Education",
            "land": "Land record",
            "burial": "Burial",
        }
        base = type_map.get(etype, etype.replace("_", " ").title() if etype else "Recorded event")
        title = f"{base} ({place})" if place else base
    # Keep concise and never end on a dangling preposition
    words = title.split()
    out = []
    for w in words:
        if sum(len(x) + 1 for x in out) + len(w) > 31:
            break
        out.append(w)
    while out and out[-1].lower().rstrip(",;:") in ("of", "in", "at", "to", "for", "and", "the", "a", "an", "on", "by", "from", "with"):
        out.pop()
    res = " ".join(out).rstrip(",;:-–—(")
    if not res:
        res = place or "Recorded milestone"
    return (res[0].upper() + res[1:]) if res else "Recorded milestone"


def render_life_timeline(p: dict, out_png: Path, fig_w: float = 7.0, fig_h: float = 1.42) -> None:
    by = p["birth_year"]
    evs = [e for e in p["events"] if e["year"] is not None and (by is None or e["year"] >= by)]
    by = by or (min(e["year"] for e in evs) if evs else 1850)
    dy = p["death_year"]
    hi = dy or (max([e["year"] for e in evs] + [by + 20]))
    span = max(12, hi - by)
    x_min, x_max = by - span * 0.08, hi + span * 0.10

    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.02, 0.16, 0.96, 0.78])
    ax.set_facecolor(CREAM)
    ax.set_xlim(x_min, x_max)
    ax.set_ylim(-1.12, 1.12)
    ax.axis("off")

    ax.plot([by, hi], [0, 0], color=NAVY, lw=2.8, solid_capstyle="round", zorder=3)
    if dy is None:
        ax.plot([hi, hi + span * 0.06], [0, 0], color=NAVY, lw=1.6, linestyle="--", zorder=3)
    ax.scatter([by], [0], s=36, color=NAVY, edgecolor="#FFFFFF", lw=1.0, zorder=5)
    ax.text(by, -0.30, f"b. {p['birth_display']}", ha="left", va="top", fontsize=5.7, fontweight="bold", color=NAVY, family="DejaVu Sans")
    if dy:
        ax.scatter([dy], [0], s=36, color=VERMILION, edgecolor="#FFFFFF", lw=1.0, zorder=5)
        ax.text(dy, -0.30, f"d. {p['death_display']}", ha="right", va="top", fontsize=5.7, fontweight="bold", color=VERMILION, family="DejaVu Sans")
    else:
        ax.text(hi, -0.30, "Death date unrecorded", ha="right", va="top", fontsize=5.4, style="italic", color=MUTED, family="DejaVu Sans")

    picked = []
    for e in evs:
        if e["year"] in (by, dy):
            continue
        if all(abs(e["year"] - x["year"]) >= max(3, span * 0.16) for x in picked):
            picked.append(e)
        if len(picked) >= 4:
            break
    tiers = [0.56, -0.68, 0.88, -0.92]
    for i, e in enumerate(picked):
        yt = tiers[i % len(tiers)]
        ax.scatter([e["year"]], [0], s=18, color=RUST, edgecolor="#FFFFFF", lw=0.6, zorder=4)
        ax.plot([e["year"], e["year"]], [0, yt * 0.75], color=RULE, lw=0.7, zorder=2)
        ha_e = "left" if e["year"] < by + span * 0.66 else "right"
        lbl = f"{e['year']} · {_semantic_milestone_label(e, p['full_name'])}"
        ax.text(e["year"], yt, lbl, ha=ha_e, va="center", fontsize=5.0, color=INK, family="DejaVu Sans",
                bbox=dict(boxstyle="round,pad=0.14", fc="#FFFFFF", ec=RULE, lw=0.4), zorder=6)

    step = 20 if span > 45 else 10
    t0 = ((int(x_min) // step) + 1) * step
    ax.plot([x_min, x_max], [-1.02, -1.02], color=RULE, lw=0.5)
    for ty in range(t0, int(x_max), step):
        ax.text(ty, -1.06, str(ty), ha="center", va="top", fontsize=5.1, color=MUTED, family="DejaVu Sans")

    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)


def render_family_context(p: dict, out_png: Path, fig_w: float = 7.0, fig_h: float = 1.75) -> None:
    # Sort parents by (is_adoptive, name) so Biological couple sits left & Adoptive couple sits right — ZERO crossed brackets!
    parents = sorted(p["parents"][:4], key=lambda x: (1 if x.get("is_adoptive") else 0, x.get("name", "")))
    spouses = p["spouses"][:2]
    children = p["children"][:12]
    two_rows = len(children) > 6

    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.01, 0.02, 0.98, 0.96])
    ax.set_facecolor(CREAM)
    ax.set_xlim(0, 100)
    ax.set_ylim(0, 100)
    ax.axis("off")

    def _card(cx, cy, w, h, title, sub, fill="#FFFFFF", ec=RULE, tc=INK, sc=MUTED):
        ax.add_patch(patches.FancyBboxPatch((cx - w / 2, cy - h / 2), w, h,
                                            boxstyle="round,pad=0.2,rounding_size=1.2", fc=fill, ec=ec, lw=0.7, zorder=3))
        ax.text(cx, cy + h * 0.17, _short_lbl(title, int(w * 1.18)), ha="center", va="center",
                fontsize=5.4, fontweight="bold", color=tc, family="DejaVu Sans", zorder=4)
        ax.text(cx, cy - h * 0.22, _short_lbl(_clean_span_for_card(sub), int(w * 1.25)), ha="center", va="center",
                fontsize=4.7, color=sc, family="DejaVu Sans", zorder=4)

    # Collapse unused top parent band when parents is empty!
    if not parents:
        ax.set_ylim(0, 74)
    # Row 1: Parents (y=88 for extra adoptive trunk headroom) — grouped cleanly by biological vs adoptive
    subj_x = 34.0 if spouses else 50.0
    if parents:
        pw = min(22.0, 92.0 / len(parents) - 2.2)
        xs = np.linspace(50 - (len(parents) - 1) * (pw + 2.5) / 2, 50 + (len(parents) - 1) * (pw + 2.5) / 2, len(parents))
        bio_xs = [px for par, px in zip(parents, xs) if not par.get("is_adoptive")]
        ado_xs = [px for par, px in zip(parents, xs) if par.get("is_adoptive")]
        for par, px in zip(parents, xs):
            is_ad = bool(par.get("is_adoptive"))
            tag = "Adoptive · " if is_ad else ""
            _card(px, 84, pw, 18, par["name"], f"{tag}{_clean_span_for_card(par['span'])}", ec=(RUST if is_ad else NAVY))
        if bio_xs:
            ax.plot([min(bio_xs), max(bio_xs)], [69, 69], color=NAVY, lw=0.85, zorder=1)
            for px in bio_xs:
                ax.plot([px, px], [75, 69], color=NAVY, lw=0.85, zorder=1)
            bx_m = sum(bio_xs) / len(bio_xs)
            ax.plot([bx_m, bx_m, subj_x - (1.5 if ado_xs else 0)], [69, 65, 65], color=NAVY, lw=0.85, zorder=1)
            ax.plot([subj_x - (1.5 if ado_xs else 0), subj_x - (1.5 if ado_xs else 0)], [65, 60], color=NAVY, lw=0.85, zorder=1)
        if ado_xs:
            ax.plot([min(ado_xs), max(ado_xs)], [67, 67], color=RUST, lw=0.85, linestyle=(0, (3, 2)), zorder=1)
            for px in ado_xs:
                ax.plot([px, px], [75, 67], color=RUST, lw=0.85, linestyle=(0, (3, 2)), zorder=1)
            ax_m = sum(ado_xs) / len(ado_xs)
            ax.plot([ax_m, ax_m, subj_x + 1.5], [67, 63, 63], color=RUST, lw=0.85, linestyle=(0, (3, 2)), zorder=1)
            ax.plot([subj_x + 1.5, subj_x + 1.5], [63, 60], color=RUST, lw=0.85, linestyle=(0, (3, 2)), zorder=1)

    # Row 2: Subject + Spouse(s) (y=51)
    _card(subj_x, 51, 27, 18, p["full_name"], p["span"], fill=NAVY, ec=NAVY, tc="#FFFFFF", sc="#E5DEC9")
    for idx_s, sp in enumerate(spouses):
        spx = 68.0 + idx_s * 16.0 if len(spouses) == 1 else (62.0 + idx_s * 24.0)
        spw = 24.0 if len(spouses) == 1 else 21.0
        _card(spx, 51, spw, 18, sp["name"], f"Spouse · {_clean_span_for_card(sp['span'])}", fill="#FAF8F4", ec=RUST)
        ax.plot([subj_x + 13.5, spx - spw / 2], [51, 51], color=RUST, lw=0.9, zorder=1)

    # Row 3: Children — vertical drop connects ALL THE WAY UP to spouse line (y=51) or subject bottom (y=42)! Zero white gap!
    if children:
        if len(spouses) == 1:
            mid_x = (subj_x + 13.5 + (68.0 - 12.0)) / 2.0
            top_stem_y = 51.0
        else:
            mid_x = subj_x
            top_stem_y = 42.0
        rows_c = [children[:6], children[6:]] if two_rows else [children]
        ys_c = [25.5, 6.5] if two_rows else [16]
        ch_h = 12.0 if two_rows else 17.0
        ax.plot([mid_x, mid_x], [top_stem_y, 34], color=NAVY, lw=0.85, zorder=1)
        for r_idx, (rc, ry) in enumerate(zip(rows_c, ys_c)):
            cw = min(15.2, 94.0 / max(1, len(rc)) - 1.4)
            if len(rc) == 1 and r_idx == 0:
                cxs = np.array([mid_x])
            else:
                cxs = np.linspace(50 - (len(rc) - 1) * (cw + 1.4) / 2, 50 + (len(rc) - 1) * (cw + 1.4) / 2, len(rc))
            if r_idx == 0:
                ax.plot([min(min(cxs), mid_x), max(max(cxs), mid_x)], [34, 34], color=NAVY, lw=0.75, zorder=1)
                if two_rows:
                    # Drop clean feeder line down left outer gutter from Row-1 bus to Row-2 bus
                    gutter_x = max(1.5, min(cxs) - cw / 2 - 2.2)
                    ax.plot([min(cxs), gutter_x, gutter_x], [34, 34, 14.8], color=NAVY, lw=0.70, zorder=1)
            else:
                gutter_x = max(1.5, min(cxs) - cw / 2 - 2.2)
                ax.plot([gutter_x, max(cxs)], [14.8, 14.8], color=NAVY, lw=0.70, zorder=1)
            for ch_o, cx in zip(rc, cxs):
                _card(cx, ry, cw, ch_h, ch_o["name"], ch_o["span"])
                if r_idx == 0:
                    ax.plot([cx, cx], [34, ry + ch_h / 2], color=NAVY, lw=0.65, zorder=1)
                else:
                    ax.plot([cx, cx], [14.8, ry + ch_h / 2], color=NAVY, lw=0.65, zorder=1)

    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)


def render_person_route_map(p: dict, out_png: Path, gdf_countries, gdf_states, gdf_lakes,
                            fig_w: float = 7.0, fig_h: float = 2.55) -> None:
    stops = p["route_stops"]
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=300, facecolor=CREAM)
    ax = fig.add_axes([0.015, 0.02, 0.97, 0.96])
    ax.set_facecolor(WATER)

    lons = [s["lng"] for s in stops]
    lats = [s["lat"] for s in stops]
    lo_x, hi_x = min(lons), max(lons)
    lo_y, hi_y = min(lats), max(lats)
    dx, dy = max(2.2, hi_x - lo_x), max(1.6, hi_y - lo_y)
    # Tight 16% padding around actual stops (never coast-to-coast when stops are CO-MI!)
    x0, x1 = lo_x - dx * 0.16, hi_x + dx * 0.16
    y0, y1 = lo_y - dy * 0.22, hi_y + dy * 0.22
    lat_mid = (y0 + y1) / 2.0
    cos_lat = max(0.35, math.cos(math.radians(lat_mid)))
    ax_aspect = (fig_w * 0.97) / (fig_h * 0.96)
    if ((x1 - x0) * cos_lat) / max(1e-6, (y1 - y0)) < ax_aspect:
        nd = ((y1 - y0) * ax_aspect) / cos_lat
        cx = (x0 + x1) / 2.0
        x0, x1 = cx - nd / 2.0, cx + nd / 2.0
    else:
        nd = ((x1 - x0) * cos_lat) / ax_aspect
        cy = (y0 + y1) / 2.0
        y0, y1 = cy - nd / 2.0, cy + nd / 2.0

    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)
    gdf_countries.plot(ax=ax, color=LAND, edgecolor="#B8AFA0", linewidth=0.55, aspect=None, zorder=1)
    gdf_states.plot(ax=ax, color="none", edgecolor="#D4CCB9", linewidth=0.38, linestyle="--", aspect=None, zorder=2)
    gdf_lakes.plot(ax=ax, color=WATER, edgecolor="#9EB8CC", linewidth=0.35, aspect=None, zorder=3)
    ax.set_aspect("auto")
    # Subtle muted state postal abbreviations for instant geographic orientation
    _st_pts = [
        ("MN", -94.3, 46.3), ("MI", -84.8, 44.3), ("WI", -89.8, 44.6), ("IA", -93.5, 42.0),
        ("IL", -89.2, 40.1), ("CO", -105.5, 39.0), ("NE", -99.8, 41.5), ("SD", -100.2, 44.4),
        ("ND", -100.4, 47.4), ("MO", -92.5, 38.4), ("IN", -86.2, 40.0), ("OH", -82.8, 40.3),
        ("KY", -85.3, 37.5), ("CA", -119.5, 37.2), ("OR", -120.6, 43.9), ("WA", -120.4, 47.4),
        ("MT", -109.6, 46.9), ("WY", -107.5, 43.0), ("KS", -98.4, 38.5), ("ID", -114.5, 44.2),
    ]
    import matplotlib.patheffects as _pe
    _st_nudge = {"CO": (-106.8, 38.8), "MI": (-86.6, 46.3), "MN": (-95.4, 47.2), "WI": (-89.9, 45.2), "IA": (-94.4, 42.1)}
    for _abbr, _slon, _slat in _st_pts:
        if _abbr in _st_nudge:
            _slon, _slat = _st_nudge[_abbr]
        if x0 + (x1 - x0) * 0.05 < _slon < x1 - (x1 - x0) * 0.05 and y0 + (y1 - y0) * 0.07 < _slat < y1 - (y1 - y0) * 0.07:
            if any(abs(_slon - s["lng"]) < (x1 - x0) * 0.055 and abs(_slat - s["lat"]) < (y1 - y0) * 0.095 for s in stops):
                continue
            ax.text(_slon, _slat, _abbr, fontsize=5.6, fontweight="bold", color="#8A8273", alpha=0.78, ha="center", va="center", family="DejaVu Sans", path_effects=[_pe.withStroke(linewidth=1.8, foreground=LAND)], zorder=2)

    for i in range(len(stops) - 1):
        a, b = stops[i], stops[i + 1]
        if math.hypot(b["lng"] - a["lng"], b["lat"] - a["lat"]) > 0.15:
            _plot_curved_arc(ax, a["lng"], a["lat"], b["lng"], b["lat"], RUST, 1.3, bow=(0.11 if i % 2 == 0 else -0.11))

    # Cluster nearby stops within ~3% of map span into clean combined medallions (e.g., "1–3") so pins NEVER blob!
    tol_x = (x1 - x0) * 0.032
    tol_y = (y1 - y0) * 0.055
    clusters: list[dict] = []
    for i, s in enumerate(stops):
        matched = None
        for cl in clusters:
            if abs(s["lng"] - cl["lng"]) < tol_x and abs(s["lat"] - cl["lat"]) < tol_y:
                matched = cl
                break
        if matched is None:
            clusters.append({"lng": s["lng"], "lat": s["lat"], "nums": [s["num"]], "has_start": (i == 0), "has_end": (i == len(stops) - 1)})
        else:
            matched["nums"].append(s["num"])
            matched["has_end"] = matched["has_end"] or (i == len(stops) - 1)

    for cl in clusters:
        col = NAVY if cl["has_start"] else (VERMILION if cl["has_end"] else RUST)
        nums = cl["nums"]
        if len(nums) == 1:
            txt = str(nums[0])
            ax.scatter(cl["lng"], cl["lat"], s=74, color=col, edgecolor="#FFFFFF", lw=0.95, zorder=7)
            ax.text(cl["lng"], cl["lat"], txt, ha="center", va="center", fontsize=5.0,
                    fontweight="bold", color="#FFFFFF", family="DejaVu Sans", zorder=8)
        else:
            if nums == list(range(nums[0], nums[-1] + 1)):
                txt = f"{nums[0]}–{nums[-1]}"
            else:
                _runs, _s0, _p0 = [], nums[0], nums[0]
                for _n0 in nums[1:]:
                    if _n0 == _p0 + 1: _p0 = _n0
                    else: _runs.append(f"{_s0}–{_p0}" if _p0 > _s0 else str(_s0)); _s0 = _p0 = _n0
                _runs.append(f"{_s0}–{_p0}" if _p0 > _s0 else str(_s0))
                txt = ",".join(_runs)
            ax.text(cl["lng"], cl["lat"], txt, ha="center", va="center", fontsize=4.6,
                    fontweight="bold", color="#FFFFFF", family="DejaVu Sans",
                    bbox=dict(boxstyle="round,pad=0.24,rounding_size=0.45", fc=col, ec="#FFFFFF", lw=0.85), zorder=8)

    _draw_scale_bar_and_north(ax, x0, x1, y0, y1, lat_mid, hubs=[{"lng": s["lng"], "lat": s["lat"]} for s in stops])
    for sp in ax.spines.values():
        sp.set_edgecolor(RULE)
        sp.set_linewidth(0.6)
    ax.set_xticks([])
    ax.set_yticks([])
    fig.savefig(out_png, dpi=300, facecolor=CREAM)
    plt.close(fig)

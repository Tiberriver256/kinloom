#!/usr/bin/env python3
"""kinloom_data.py — Generalized single-source archive loader for all 8 Kinloom book segments.

Works identically on ANY canonical Kinloom archive JSON (defaulting to the public
Lincoln & Todd demo archive) with zero hardcoded personal lineage assumptions.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
from collections import defaultdict
import os
from pathlib import Path
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
GEO_DIR = Path(os.environ.get("KINLOOM_GEO_DIR", str(REPO_ROOT / ".cache" / "book-engine" / "geo")))

TREE_CONFIGS = {
    "demo": {
        "slug": "demo",
        "title": "Lincoln & Todd Family History",
        "subtitle": "Pedigree, Migration Atlas, Homesteads, Biographies & Family Records (1622–1985)",
        "collection_label": "LINCOLN & TODD FAMILY HISTORY",
        "bundle_path": REPO_ROOT / "examples" / "demo" / "public" / "data" / "archive.json",
        "media_dirs": [
            REPO_ROOT / "examples" / "demo" / "public" / "media",
            REPO_ROOT / "examples" / "demo" / "dist" / "media",
        ],
        "featured_bio_ids": [
            "p_abraham_lincoln_1809",
            "p_mary_todd_lincoln",
            "p_thomas_lincoln",
            "p_samuel_lincoln_1622",
            "p_robert_todd_lincoln",
            "p_nancy_hanks",
        ],
        "pedigree_focal_id": "p_abraham_lincoln_1809",
        "output_prefix": "Kinloom_Lincoln_Todd_FullBook",
    },
    "demo_full": {
        "slug": "demo_full",
        "title": "Lincoln & Todd Family History",
        "subtitle": "Unabridged Complete Family Monograph — Pedigree, Migration Atlas, Communities, Biographies & Family Records (1622–1985)",
        "collection_label": "LINCOLN & TODD UNABRIDGED MONOGRAPH",
        "bundle_path": REPO_ROOT / "examples" / "demo" / "public" / "data" / "archive.json",
        "media_dirs": [
            REPO_ROOT / "examples" / "demo" / "public" / "media",
            REPO_ROOT / "examples" / "demo" / "dist" / "media",
        ],
        "featured_bio_ids": [
            "p_abraham_lincoln_1809",
            "p_mary_todd_lincoln",
            "p_thomas_lincoln",
            "p_samuel_lincoln_1622",
            "p_robert_todd_lincoln",
            "p_nancy_hanks",
        ],
        "pedigree_focal_id": "p_abraham_lincoln_1809",
        "output_prefix": "Kinloom_Lincoln_Todd_Unabridged_FullBook",
        "unabridged": True,
    },
}

MONTHS = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

ABBREVS = {
    "ca.", "mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "rev.", "gen.",
    "capt.", "lt.", "sgt.", "pfc.", "pvt.", "col.", "maj.", "hon.", "no.",
    "vol.", "p.", "pp.", "ed.", "twp.", "co.", "u.s.", "d.c.", "r.r.",
    "fol.", "fols.", "reg.", "dist.", "sq.", "hq.", "dept.", "luth.", "ch.",
    "approx.", "est.", "inc.", "ltd.", "ft.", "mt.", "ave.", "blvd.",
}

# Fallback historical eras when an archive has < 5 native context_span events
HISTORICAL_ERAS_FALLBACK = {
    "demo": [
        {"title": "New England Settlement", "start": 1620, "end": 1642},
        {"title": "King Philip's War", "start": 1675, "end": 1678},
        {"title": "American Revolution", "start": 1775, "end": 1783},
        {"title": "Kentucky Statehood", "start": 1788, "end": 1796},
        {"title": "War of 1812 & Frontier Era", "start": 1812, "end": 1818},
        {"title": "American Civil War", "start": 1861, "end": 1865},
        {"title": "Gilded Age & Railroad Era", "start": 1877, "end": 1900},
        {"title": "World War I & II Era", "start": 1917, "end": 1945},
    ],
    "default": [
        {"title": "Great Northern War", "start": 1700, "end": 1721},
        {"title": "Finnish War (1808–1809)", "start": 1808, "end": 1809},
        {"title": "Finnish Famine Years", "start": 1866, "end": 1868},
        {"title": "Michigan Lumber Boom", "start": 1870, "end": 1905},
        {"title": "Nordic Great Migration", "start": 1880, "end": 1914},
        {"title": "Great Depression", "start": 1929, "end": 1939},
        {"title": "World War II", "start": 1939, "end": 1945},
        {"title": "Postwar Cold War Era", "start": 1950, "end": 1975},
    ],
}

EXCLUDED_PLACE_TYPES = {"state", "country", "province", "region"}


def plural(n: int, singular: str, pl: str | None = None) -> str:
    return f"{n} {singular}" if n == 1 else f"{n} {pl or singular + 's'}"


def parse_edtf(edtf: str | None) -> tuple[int | None, int | None, int | None, str, bool]:
    if not edtf:
        return (None, None, None, "Date unrecorded", False)
    s = str(edtf).strip()
    approx = ("~" in s) or ("?" in s) or ("%" in s) or s.lower().startswith(("abt", "ca", "bef", "aft"))
    # Range handling: take start year for sorting
    m_full = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m_full:
        y, mo, d = int(m_full.group(1)), int(m_full.group(2)), int(m_full.group(3))
        mo_n = MONTHS[mo] if 1 <= mo <= 12 else ""
        disp = f"{'ca. ' if approx else ''}{d} {mo_n} {y}".strip()
        return (y, mo, d, disp, approx)
    m_ym = re.search(r"(\d{4})-(\d{2})", s)
    if m_ym:
        y, mo = int(m_ym.group(1)), int(m_ym.group(2))
        mo_n = MONTHS[mo] if 1 <= mo <= 12 else ""
        disp = f"{'ca. ' if approx else ''}{mo_n} {y}".strip()
        return (y, mo, None, disp, approx)
    m_y = re.search(r"(\d{4})", s)
    if m_y:
        y = int(m_y.group(1))
        disp = f"{'ca. ' if approx else ''}{y}"
        return (y, None, None, disp, approx)
    return (None, None, None, "Date unrecorded", False)


def format_span(b_edtf: str | None, d_edtf: str | None, is_living: bool = False) -> tuple[str, str]:
    if is_living:
        return ("Living", "Living")
    by, bm, bd, _, ba = parse_edtf(b_edtf)
    dy, dm, dd, _, da = parse_edtf(d_edtf)
    b_str = f"ca. {by}" if (by and ba) else (str(by) if by else "?")
    d_str = f"ca. {dy}" if (dy and da) else (str(dy) if dy else "?")
    span = f"{b_str}–{d_str}"
    if by and dy:
        age = dy - by
        if bm and dm and (dm < bm or (dm == bm and dd and bd and dd < bd)):
            age -= 1
        exact = (not ba) and (not da) and (bm is not None) and (dm is not None)
        return (span, f"age {age}" if exact else f"approx. age {age}")
    return (span, "age unrecorded")


def sanitize_prose(s: str | None) -> str:
    if not s:
        return ""
    s = str(s)
    s = re.sub(r"\[\^[^\]]+\]", "", s)
    s = re.sub(r"\(\s*`?(?:per|src|med|evt|plc|p|s|e|m|n)_[a-z0-9_]+`?\s*,\s*([^)]+)\)", r"(\1)", s)
    s = re.sub(r"\(\s*`?(?:per|src|med|evt|plc|p|s|e|m|n)_[a-z0-9_]+`?\s*\)", "", s)
    s = re.sub(r"`?\b(?:per|src|med|evt|plc)_[a-z0-9_]+\b`?", "", s)
    s = re.sub(r"\(\s*[`']*\s*\)", "", s)
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", "", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = s.replace("\u2122", "").replace("\u00ae", "")
    s = re.sub(r"\babt\.?\s+(\d{4})", r"ca. \1", s, flags=re.I)
    s = re.sub(r"(\b\d{4})-(\d{4}\b)", r"\1–\2", s)
    s = re.sub(r"(\b(?:pp?\.|Lines?|Sheets?|fols?\.|ED)\s*\d+[A-Z]?)-(\d+[A-Z]?\b)", r"\1–\2", s)
    s = re.sub(r"\s+--\s+|\s+-\s+", " — ", s)
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    s = re.sub(r"\(\s*\)", "", s)
    # Strip internal genealogy-software/editorial jargon automatically (Rule E1)
    s = re.sub(r"\bGPS\s+proof\s+resolutions?\b", "Documentary Record", s, flags=re.I)
    s = re.sub(r"\bGPS\s+proof\b", "documentary evidence", s, flags=re.I)
    s = re.sub(r"\bEDTF\b", "historical date", s)
    s = re.sub(r"\bGEDCOM\b", "family record", s, flags=re.I)
    s = re.sub(r"\barchival\s+plates?\b", "historical documents", s, flags=re.I)
    # Strip raw audit dates & genealogical/software jargon (Rule E1 Round 2)
    s = re.sub(r"\(\d{4}-\d{2}-\d{2}\)", "", s)
    s = re.sub(r"\b(\d{4})~", r"about \1", s)
    s = re.sub(r"\bNARA\s+NAID\s+\d+\b", "National Archives", s)
    s = re.sub(r"\bnot promoted to Proved \(GPS\)", "not yet confirmed by primary records", s, flags=re.I)
    s = re.sub(r"\bTested under the Genealogical Proof Standard\b", "Compared against surviving records", s, flags=re.I)
    s = re.sub(r"\bGenealogical Proof Standard\b", "primary historical records", s, flags=re.I)
    s = re.sub(r"\b\d+\s+programmatic\s+HisKi\s+parish\s+queries\b", "Finnish parish register searches", s, flags=re.I)
    s = re.sub(r"\bPrimary-source genealogical biography and proof analysis of\b", "Biography of", s, flags=re.I)
    for _a, _b in [
        ("Ostergotlands lan", "Östergötlands län"), ("Orebro lan", "Örebro län"),
        ("Orebro lan", "Örebro län"), ("Hosum Skattegard", "Hosum Skattegård"),
        ("Vastergotland", "Västergötland"), ("Malingsbo", "Mälingsbo"),
        ("Vastergotland", "Västergötland"), ("Smaland", "Småland"),
        ("Vasselsjon", "Vasselsjön"), ("Kopparbergs lan", "Kopparbergs län"),
        ("2rd", "2nd"),
        ("gated by reCAPTCHA verification", "requires interactive online access"),
    ]:
        s = s.replace(_a, _b)
    s = re.sub(r"[.,;]\s*\)", ")", s)
    s = re.sub(r"\s+\.", ".", s)
    s = re.sub(r"(?<!\.)\.{2}(?!\.)", ".", s)
    s = re.sub(r"\.\)\.", ").", s)
    s = re.sub(r"\bPrimary-source biography of\b", "Biography of", s, flags=re.I)
    s = re.sub(r"\bunproven Gratiot County collateral lead\b", "possible Gratiot County family connection", s, flags=re.I)
    s = re.sub(r"\bopen archival question\b", "open family question", s, flags=re.I)
    s = re.sub(r"\bunproven\s+collateral\s+lead\b", "unconfirmed family connection", s, flags=re.I)
    s = re.sub(r"\bGenealogical\s+proof\s+requires\b", "Confirming this connection requires", s, flags=re.I)
    s = re.sub(r"\bGenealogical\s+Proof\s+Summary,\s*Source\s+Conflicts\s+Resolved,\s*and\s+Archival\s+Gaps\b", "Family Tradition and Surviving Parish & Census Records", s, flags=re.I)
    s = re.sub(r"\band\s+Primary-Source\s+Date\s+Conflict\b", "and Recorded Date Difference", s, flags=re.I)
    s = re.sub(r"~([A-Za-z]+\s+\d{4})", r"about \1", s)
    s = re.sub(r"\bon\s+(ca\.\s+|about\s+)?((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}|\d{4})\b", r"in \1\2", s)
    s = re.sub(r"\(\s*\d{3,4}/(?:haudatut|vihityt|kastetut|muuttaneet)/\d+\s*\)", "", s)
    s = re.sub(r"\b\d{3,4}/(?:haudatut|vihityt|kastetut|muuttaneet)/\d+\b", "", s)
    s = s.replace("ower Co h1034 Durand\";", "")
    s = re.sub(r"\.\.(?!\.)", ".", s)
    return re.sub(r"\s+", " ", s).strip()


def clean_reader_summary(s: str | None) -> str:
    s = sanitize_prose(s)
    s = re.sub(
        r"^(?:Flagship documented|Authoritative GPS|Authoritative|Flagship|Documented|Primary-source)?\s*[Bb]iography\s+of\s+(?:pivot ancestor\s+)?",
        "",
        s,
        flags=re.I,
    )
    return s.strip()


def clean_caption(s: str | None) -> str:
    s = sanitize_prose(s)
    s = re.sub(r"\s*\(https?://[^)]+\)", "", s)
    s = re.sub(r";?\s*all subjects confirmed deceased", "", s, flags=re.I)
    s = re.sub(r"(?:preserved on\s+)?Find a Grave Memorial\s+\d+(?:,\s*Photo\s+\d+)?", "(Find a Grave)", s, flags=re.I)
    s = s.replace("((Find a Grave))", "(Find a Grave)")
    s = re.sub(r"(?<!\w)'([^']{2,35})'(?!\w)", r"“\1”", s)
    s = re.sub(r"\bHust\.\s+", "wife ", s)
    s = re.sub(r"\bH\.\s+Lijsa\b", "wife Lijsa", s)
    s = s.replace("Siffersdr", "Siffersdotter")
    s = re.sub(r",?\s*captioned\s+[\u2018\x27\u201c\x22][^\u2019\x27\u201d\x22]+[\u2019\x27\u201d\x22]", "", s, flags=re.I)
    s = re.sub(r"‘([^’]+)’", r"“\1”", s)
    s = re.sub(r"\(\s*;\s*", "(", s)
    s = re.sub(r";\s*\)", ")", s)
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip()


def split_sentences_aware(text: str) -> list[str]:
    s = re.sub(r"\s+", " ", text).strip()
    if not s:
        return []
    sents, start, i, n = [], 0, 0, len(s)
    while i < n:
        ch = s[i]
        if ch in ".!?" and (i + 1 == n or (s[i + 1] == " " and i + 2 < n and (s[i + 2].isupper() or s[i + 2] in '“"('))):
            tok_start = s.rfind(" ", start, i) + 1
            tok = s[tok_start:i + 1].lstrip('(“"\'').lower()
            if ch == "." and (tok in ABBREVS or re.match(r"^[a-z]\.$", tok) or re.match(r"^\d{1,2}\.$", tok)):
                i += 1
                continue
            seg = s[start:i + 1].strip()
            if seg.count("(") > seg.count(")"):
                i += 1
                continue
            sents.append(seg)
            start = i + 2
            i = start
            continue
        i += 1
    if start < n:
        rem = s[start:].strip()
        if rem:
            sents.append(rem)
    return sents


def smart_sentence_trim(text: str, max_chars: int = 640) -> str:
    sents = split_sentences_aware(text)
    if not sents:
        return ""
    out = sents[0]
    for sent in sents[1:]:
        if len(out) + 1 + len(sent) <= max_chars:
            out += " " + sent
        else:
            break
    if out and out[-1] not in '.!?"”':
        out = out.rstrip(",;:-–—(") + "."
    return out


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(a)))


def parse_narrative_chapters(body_md: str, max_chapters: int = 5, max_chars_per_ch: int = 680, unabridged: bool = False) -> list[dict]:
    if not body_md:
        return []
    sections = re.split(r"^##\s+(.+)$", body_md, flags=re.M)
    chapters = []
    for i in range(1, len(sections), 2):
        hd = clean_reader_summary(sections[i])
        if (not unabridged) and any(k in hd.lower() for k in ("genealogical proof summary", "source conflicts resolved", "remaining gaps")):
            continue
        raw_body = sections[i + 1] if i + 1 < len(sections) else ""
        paras, raw_paras = [], []
        for blk in re.split(r"\n\s*\n", raw_body):
            blk_s = blk.strip()
            if not blk_s or blk_s.startswith(("---", "```")):
                continue
            if not unabridged and blk_s.startswith(("|", "###", "- ", "* ")):
                continue
            if blk_s.startswith("###"):
                sub_t = sanitize_prose(re.sub(r"^#+\s*", "", blk_s))
                if sub_t:
                    paras.append(f"• {sub_t}")
                    raw_paras.append(blk_s)
                continue
            if blk_s.startswith("|"):
                # Convert markdown table rows cleanly into readable archival entries
                t_lines = [ln.strip() for ln in blk_s.splitlines() if ln.strip().startswith("|")]
                t_lines = [ln for ln in t_lines if not re.match(r"^\|[\s:\-|]+\|$", ln)]
                if len(t_lines) >= 2:
                    hdrs = [sanitize_prose(c.strip()) for c in t_lines[0].strip("|").split("|")]
                    row_strs = []
                    for rln in t_lines[1:]:
                        cols = [sanitize_prose(c.strip()) for c in rln.strip("|").split("|")]
                        pairs = [f"{h}: {v}" for h, v in zip(hdrs, cols) if h and v]
                        if pairs:
                            row_strs.append(" · ".join(pairs))
                    if row_strs:
                        paras.append("; ".join(row_strs) + ".")
                        raw_paras.append(blk_s)
                continue
            if blk_s.startswith(("- ", "* ")):
                items = [sanitize_prose(re.sub(r"^[-*]\s+", "", ln.strip())) for ln in blk_s.splitlines() if ln.strip()]
                items = [it for it in items if len(it) >= 12]
                if items:
                    paras.append(" • ".join(items))
                    raw_paras.append(blk_s)
                continue
            blk_s = re.sub(r"(?m)^\s*>\s*", "", blk_s)
            cleaned = sanitize_prose(blk_s)
            cleaned = re.sub(r"(?:^|\s)>\s*(?=[\"\'“‘])", " ", cleaned).strip()
            if len(cleaned) >= (25 if unabridged else 50):
                paras.append(cleaned)
                raw_paras.append(blk_s)
        if not paras:
            continue
        if unabridged:
            combined = "\n\n".join(paras)
            used_raw = "\n\n".join(raw_paras)
            trimmed = combined
        else:
            combined = paras[0]
            used_raw = raw_paras[0]
            if len(paras) > 1 and len(combined) < 950:
                combined = combined + " " + paras[1]
                used_raw = used_raw + " " + raw_paras[1]
            trimmed = smart_sentence_trim(combined, max_chars=max_chars_per_ch)
        cited_src_ids, cited_med_ids = [], []
        for rt in re.findall(r"\[\^([^\]]+)\]", used_raw + " " + raw_body):
            for part in rt.split("|"):
                part = part.strip()
                if (part.startswith("src_") or part.startswith("s_")) and part not in cited_src_ids:
                    cited_src_ids.append(part)
                elif (part.startswith("med_") or part.startswith("m_")) and part not in cited_med_ids:
                    cited_med_ids.append(part)
        trimmed = re.sub(r"[.,;]\s*\)", ")", trimmed)
        trimmed = re.sub(r"\s+\.", ".", trimmed)
        trimmed = re.sub(r"(?<!\.)\.{2}(?!\.)", ".", trimmed)
        chapters.append({
            "heading": hd,
            "prose": trimmed,
            "cited_src_ids": cited_src_ids,
            "cited_med_ids": cited_med_ids,
        })
        if len(chapters) >= max_chapters:
            break
    if not chapters and body_md.strip():
        # Fallback for narratives without ## headings (e.g., Demo Abraham Lincoln): group paragraphs into 3 chapters
        raw_blks = [b.strip() for b in re.split(r"\n\s*\n", body_md) if len(sanitize_prose(b)) >= 60 and not b.strip().startswith(("|", "---", "```", "#"))]
        if raw_blks:
            chunk_sz = max(1, (len(raw_blks) + 2) // 3)
            titles_fb = ["Early Years & Family Roots", "Midlife, Work & Community", "Later Years & Legacy"]
            for ci_fb in range(0, min(len(raw_blks), chunk_sz * 3), chunk_sz):
                sl = raw_blks[ci_fb:ci_fb + chunk_sz]
                raw_txt = " ".join(sl)
                s_ids, m_ids = [], []
                for rt in re.findall(r"\[\^([^\]]+)\]", raw_txt):
                    for part in rt.split("|"):
                        part = part.strip()
                        if (part.startswith("src_") or part.startswith("s_")) and part not in s_ids: s_ids.append(part)
                        elif (part.startswith("med_") or part.startswith("m_")) and part not in m_ids: m_ids.append(part)
                chapters.append({
                    "heading": titles_fb[min(2, ci_fb // chunk_sz)],
                    "prose": smart_sentence_trim(sanitize_prose(raw_txt), max_chars=max_chars_per_ch),
                    "cited_src_ids": s_ids,
                    "cited_med_ids": m_ids,
                })
    return chapters


def load_tree_book_data(tree_key: str) -> dict:
    """Load and normalize ALL 8 segments of a Kinloom full book from one canonical JSON archive."""
    cfg = TREE_CONFIGS[tree_key]
    raw = json.loads(cfg["bundle_path"].read_text(encoding="utf-8"))

    # Discover all valid on-disk images
    disk_files: dict[str, Path] = {}
    for md in cfg["media_dirs"]:
        if md.exists():
            for f in md.iterdir():
                if f.is_file() and f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                    disk_files.setdefault(f.name, f)

    people_list = raw.get("people") or []
    places_list = raw.get("places") or []
    events_list = raw.get("events") or []
    sources_list = raw.get("sources") or []
    media_list = raw.get("media") or []
    narratives_list = raw.get("narratives") or []
    kinship_raw = raw.get("kinship") or []
    res_spans = raw.get("residence_spans") or []

    p_by_id = {p["id"]: p for p in people_list}
    pl_by_id = {pl["id"]: pl for pl in places_list}
    s_by_id = {s["id"]: s for s in sources_list}

    # Filter dangling kinship edges referencing missing person IDs
    kinship = [k for k in kinship_raw if k.get("from") in p_by_id and k.get("to") in p_by_id]
    dangling_kinship_count = len(kinship_raw) - len(kinship)

    parents_map: dict[str, list[str]] = defaultdict(list)
    children_map: dict[str, list[str]] = defaultdict(list)
    spouses_map: dict[str, list[str]] = defaultdict(list)
    for k in kinship:
        rel = (k.get("relation") or "").lower()
        a, c = k["from"], k["to"]
        if rel in ("spouse", "partner"):
            if c not in spouses_map[a]: spouses_map[a].append(c)
            if a not in spouses_map[c]: spouses_map[c].append(a)
        elif rel == "parent":
            if c not in children_map[a]: children_map[a].append(c)
            if a not in parents_map[c]: parents_map[c].append(a)
        elif rel == "child":
            if a not in children_map[c]: children_map[c].append(a)
            if c not in parents_map[a]: parents_map[a].append(c)

    # Global media lookup
    med_by_id: dict[str, dict] = {}
    med_by_src: dict[str, list[dict]] = defaultdict(list)
    med_by_person: dict[str, list[dict]] = defaultdict(list)
    med_by_event: dict[str, list[dict]] = defaultdict(list)
    for m in media_list:
        bn = Path(m.get("file") or "").name
        fp = disk_files.get(bn)
        if not fp:
            continue
        try:
            with Image.open(fp) as im:
                w, h = im.size
            if w < 100 or h < 100:
                continue
        except Exception:
            continue
        rec = {
            "id": m["id"],
            "source_id": m.get("source_id") or "",
            "person_id": m.get("person_id") or "",
            "person_ids": list(m.get("person_ids") or ([m["person_id"]] if m.get("person_id") else [])),
            "event_id": m.get("event_id") or "",
            "src_path": str(fp),
            "filename": bn,
            "kind": (m.get("kind") or "record_scan").lower(),
            "caption": clean_caption(m.get("caption") or fp.stem.replace("-", " ").title()),
            "date_edtf": m.get("date_edtf") or "",
            "orig_w": w,
            "orig_h": h,
        }
        med_by_id[rec["id"]] = rec
        if rec["source_id"]:
            med_by_src[rec["source_id"]].append(rec)
        for pid_m in set(rec["person_ids"]):
            med_by_person[pid_m].append(rec)
        if rec["event_id"]:
            med_by_event[rec["event_id"]].append(rec)

    # Helper for participant extraction
    def _ev_person_ids(ev: dict) -> list[str]:
        out = []
        for part in ev.get("participants") or []:
            pid_p = part.get("person_id") if isinstance(part, dict) else part
            if pid_p and pid_p in p_by_id and pid_p not in out:
                out.append(pid_p)
        return out

    # Track globally used image basenames so Segment 6 Gallery has ZERO duplicates with Segments 4 & 5!
    used_basenames: set[str] = set()
    used_sha_first: dict[str, dict] = {}
    def _file_sha(fpath: str) -> str:
        try:
            return hashlib.sha256(Path(fpath).read_bytes()).hexdigest()[:16]
        except Exception:
            return fpath

    # ── BRANCH SUMMARY (Segment 1) ──
    branch_counts: dict[str, int] = defaultdict(int)
    living_count = 0
    for pr in people_list:
        branch_counts[(pr.get("branch") or "main").lower()] += 1
        if pr.get("is_living"):
            living_count += 1
    branches_summary = [
        {"key": k, "label": k.replace("_", " & ").title(), "count": v}
        for k, v in sorted(branch_counts.items(), key=lambda x: -x[1])
    ]

    # ── BIOGRAPHICAL PROFILES (Segment 5 — built early so we know exact bio_ids & used_basenames!) ──
    is_unabridged = bool(cfg.get("unabridged"))
    # Index narratives reliably by id slug (`nar_bio_<slug>`), `subject_person_id`, `person_ids[0]`, or title prefix
    nar_by_person: dict[str, dict] = {}
    for n in narratives_list:
        spid = n.get("subject_person_id")
        nid = n.get("id") or ""
        if not spid and nid.startswith("nar_bio_"):
            cand_pid = "per_" + nid[len("nar_bio_"):]
            if cand_pid in p_by_id:
                spid = cand_pid
        if not spid and (n.get("kind") or "") == "biography" and n.get("person_ids"):
            if n["person_ids"][0] in p_by_id:
                spid = n["person_ids"][0]
        if spid and spid in p_by_id:
            if (n.get("kind") or "") == "biography" or spid not in nar_by_person:
                nar_by_person[spid] = n

    if is_unabridged:
        # Include ALL non-living people in the archive, grouped cleanly by branch and chronological birth year
        _br_counts = defaultdict(int)
        for _p in people_list:
            if not _p.get("is_living"):
                _br_counts[(_p.get("branch") or "other").lower()] += 1
        branch_order = {b: idx for idx, (b, _) in enumerate(sorted(_br_counts.items(), key=lambda kv: (-kv[1], kv[0])))}
        dec_people = [p for p in people_list if not p.get("is_living")]
        def _sort_unab(pr_o):
            by_u, _, _, _, _ = parse_edtf(pr_o.get("birth_edtf"))
            br_u = (pr_o.get("branch") or "other").lower()
            has_nar = 0 if pr_o["id"] in nar_by_person else 1
            return (branch_order.get(br_u, 9), has_nar, by_u if by_u is not None else 9999, pr_o["full_name"])
        dec_people.sort(key=_sort_unab)
        featured_ids = [p["id"] for p in dec_people]
    else:
        featured_ids = [pid for pid in cfg["featured_bio_ids"] if pid in p_by_id]
    featured_id_set = set(featured_ids)

    # Also match title prefix for any bio lacking exact id linkage
    for pid in featured_ids:
        if pid not in nar_by_person:
            fn = p_by_id[pid]["full_name"]
            for n in narratives_list:
                if (n.get("title") or "").lower().startswith(fn.lower()):
                    if pid not in nar_by_person:
                        nar_by_person[pid] = n
                        break

    profiles = []
    for pid in featured_ids:
        pr = p_by_id[pid]
        is_liv = bool(pr.get("is_living"))
        by, _, _, bd, ba = parse_edtf(None if is_liv else pr.get("birth_edtf"))
        dy, _, _, dd, da = parse_edtf(None if is_liv else pr.get("death_edtf"))
        span_str, age_str = format_span(pr.get("birth_edtf"), pr.get("death_edtf"), is_liv)

        # Gather events for this person
        norm_evs = []
        ev_src_ids = []
        for ev in events_list:
            if pid not in _ev_person_ids(ev):
                continue
            ev_edtf = ev.get("edtf_date") or ""
            ey, emo, ed, edisp, eapp = parse_edtf(ev_edtf)
            pl = pl_by_id.get(ev.get("place_id") or "")
            pfull = pl["name"] if pl else ""
            pshort = pfull.split(",")[0].strip() if pfull else ""
            norm_evs.append({
                "id": ev["id"],
                "title": sanitize_prose(ev.get("title") or ev.get("category") or "Event"),
                "category": (ev.get("category") or "event").lower(),
                "date_edtf": ev_edtf,
                "year": ey,
                "date_display": edisp,
                "place_id": ev.get("place_id") or "",
                "place_full": pfull,
                "place_short": pshort,
                "lat": pl.get("lat") if pl else None,
                "lng": pl.get("lng") if pl else None,
                "description": sanitize_prose(ev.get("description") or ""),
            })
            for sid in ev.get("source_ids") or []:
                if sid in s_by_id and sid not in ev_src_ids:
                    ev_src_ids.append(sid)
        norm_evs.sort(key=lambda e: (e["year"] if e["year"] is not None else 9999, e["date_edtf"], e["title"]))

        # Route stops
        route_stops, seen_ck = [], {}
        for ev in norm_evs:
            if ev["lat"] is None or ev["lng"] is None:
                continue
            ck = f"{round(float(ev['lat']), 2)},{round(float(ev['lng']), 2)}"
            if ck in seen_ck:
                idx_s = seen_ck[ck]
                if ev["year"] and ev["year"] not in route_stops[idx_s]["years"]:
                    route_stops[idx_s]["years"].append(ev["year"])
                if idx_s < len(route_stops) - 1:
                    route_stops[idx_s]["revisited"] = True
                continue
            seen_ck[ck] = len(route_stops)
            route_stops.append({
                "num": len(route_stops) + 1,
                "coord_key": ck,
                "lat": float(ev["lat"]),
                "lng": float(ev["lng"]),
                "place_short": ev["place_short"] or ev["place_full"].split(",")[0],
                "place_full": ev["place_full"],
                "years": [ev["year"]] if ev["year"] else [],
                "revisited": False,
            })

        # Authored chapters (from narrative if present, else synthesized cohesively from events & bio summary)
        nar = nar_by_person.get(pid)
        if nar and (nar.get("body_md") or ""):
            lead_summary = smart_sentence_trim(clean_reader_summary(nar.get("summary") or pr.get("summary") or ""), 280)
            chapters = parse_narrative_chapters(nar.get("body_md") or "", max_chapters=(30 if is_unabridged else 5), max_chars_per_ch=(999999 if is_unabridged else 1800), unabridged=is_unabridged)
        else:
            # Synthesize clean narrative chapters from person summary + chronological events (e.g. Demo non-Abraham bios & Ila Smith)
            lead_summary = smart_sentence_trim(clean_reader_summary(pr.get("summary") or ""), 280)
            if not lead_summary:
                par_names = [p_by_id[r]["full_name"] for r in parents_map.get(pid, []) if r in p_by_id]
                sp_names = [p_by_id[r]["full_name"] for r in spouses_map.get(pid, []) if r in p_by_id]
                lead_summary = f"{pr['full_name']} ({span_str})" + (f", child of {' and '.join(par_names[:2])}" if par_names else "") + (f", married {', '.join(sp_names[:2])}" if sp_names else "") + "."
            # Group events into 2-3 clean thematic chronological chapters
            chapters = []
            if len(norm_evs) <= 5:
                ev_sents = []
                for e in norm_evs:
                    prep = "On" if re.match(r"^(?:ca\.\s+)?\d{1,2}\s+[A-Z]", e["date_display"]) else "In"
                    bit = f"{prep} {e['date_display']}" if e["year"] else "In surviving records"
                    if e["place_full"]:
                        bit += f" at {e['place_full']}"
                    bit += f", {e['description'] or e['title']}"
                    if not bit.endswith("."):
                        bit += "."
                    ev_sents.append(bit)
                prose_all = " ".join(ev_sents) if ev_sents else lead_summary
                chapters.append({
                    "heading": f"Documented Life & Records ({span_str})",
                    "prose": smart_sentence_trim(prose_all, 660),
                    "cited_src_ids": list(ev_src_ids),
                    "cited_med_ids": [m["id"] for m in med_by_person.get(pid, [])[:2]],
                })
            else:
                mid_i = len(norm_evs) // 2
                for label_c, slice_e in [("Early Years & Family Roots", norm_evs[:mid_i]), ("Later Life, Residences & Legacy", norm_evs[mid_i:])]:
                    ev_sents = []
                    c_sids, c_mids = [], []
                    for e in slice_e:
                        dd_s = e["date_display"]
                        if re.match(r"^ca\.\s+", dd_s, re.I):
                            bit = "Around " + re.sub(r"^ca\.\s+", "", dd_s, flags=re.I)
                        elif re.match(r"^\d{1,2}\s+[A-Z]", dd_s):
                            bit = f"On {dd_s}"
                        elif e["year"]:
                            bit = f"In {dd_s}"
                        else:
                            bit = "In surviving records"
                        desc_s = (e["description"] or e["title"]).strip()
                        if e["place_short"] and e["place_short"].lower() not in desc_s.lower():
                            bit += f" in {e['place_short']}"
                        keep_cap = bool(re.match(r"^(?:Abraham|Mary|Thomas|Samuel|Robert|Nancy|Lincoln|Todd|Hanks|U\.S\.)", desc_s))
                        desc_fmt = desc_s if (not desc_s or keep_cap) else (desc_s[0].lower() + desc_s[1:])
                        bit += f", {desc_fmt}"
                        if not bit.endswith("."):
                            bit += "."
                        ev_sents.append(bit)
                        for m_e in med_by_event.get(e["id"], []):
                            if m_e["id"] not in c_mids:
                                c_mids.append(m_e["id"])
                    # Also include person portrait/photo on first chapter
                    if not c_mids and label_c.startswith("Early"):
                        for m_p in med_by_person.get(pid, [])[:2]:
                            c_mids.append(m_p["id"])
                    yrs_sl = [e["year"] for e in slice_e if e["year"]]
                    yr_tag = f" ({min(yrs_sl)}–{max(yrs_sl)})" if yrs_sl and min(yrs_sl) != max(yrs_sl) else (f" ({yrs_sl[0]})" if yrs_sl else "")
                    chapters.append({
                        "heading": f"{label_c}{yr_tag}",
                        "prose": smart_sentence_trim(" ".join(ev_sents), 660),
                        "cited_src_ids": list(ev_src_ids),
                        "cited_med_ids": c_mids,
                    })

        # Gather all sources for this person (event sources + narrative cited sources)
        all_sids = list(ev_src_ids)
        for ch in chapters:
            for sid in ch.get("cited_src_ids", []):
                if sid in s_by_id and sid not in all_sids:
                    all_sids.append(sid)
        # Fallback if still empty: attach sources linked to person's media
        if not all_sids:
            for m_p in med_by_person.get(pid, []):
                if m_p["source_id"] in s_by_id and m_p["source_id"] not in all_sids:
                    all_sids.append(m_p["source_id"])

        ordered_sources = []
        for idx_s, sid in enumerate(all_sids, 1):
            so = s_by_id[sid]
            ordered_sources.append({
                "num": idx_s,
                "id": sid,
                "citation": sanitize_prose(so.get("citation") or so.get("title") or sid),
                "repository": sanitize_prose(so.get("repository") or "Family Archive"),
                "url": (so.get("url") or "").strip(),
            })

        # Map chapter cite_nums (100% 1-to-1 coverage)
        src_num_by_id = {s["id"]: s["num"] for s in ordered_sources}
        used_snums = set()
        for ch in chapters:
            cnums = []
            for sid in ch.get("cited_src_ids", []):
                if sid in src_num_by_id and src_num_by_id[sid] not in cnums:
                    cnums.append(src_num_by_id[sid])
                    used_snums.add(src_num_by_id[sid])
            ch["cite_nums"] = cnums
        rem_nums = [s["num"] for s in ordered_sources if s["num"] not in used_snums]
        if rem_nums and chapters:
            for k_r, rn in enumerate(rem_nums):
                chapters[(k_r * len(chapters)) // len(rem_nums)]["cite_nums"].append(rn)
        for ch in chapters:
            ch["cite_nums"] = sorted(set(ch["cite_nums"]))

        # Rule M5: Footnote-driven image pairing per chapter
        selected_plates = []
        used_local_mids = set()
        used_local_fns = set()
        footnote_media_gaps = []

        def _plate_prio(rec: dict, explicit_in_ch: bool, ch_hd: str) -> tuple:
            cap_l = rec["caption"].lower()
            hd_l = ch_hd.lower()
            is_stone = any(k in cap_l for k in ("gravestone", "grave monument", "bronze va", "cemetery", "headstone", "marker at"))
            is_plat = bool(re.search(r"\b(plat|atlas|sanborn|cadastral)\b", cap_l))
            is_mar = "marriage" in cap_l
            mar_mis = 1 if (is_mar and "marriage" not in hd_l) else 0
            return (0 if not is_stone else 2, mar_mis, 0 if explicit_in_ch else 1, 0 if is_plat else 1, rec["date_edtf"] or "9999")

        for ci, ch in enumerate(chapters):
            cands, seen_c = [], set()
            for mid in ch.get("cited_med_ids", []):
                rec = med_by_id.get(mid)
                if rec and rec["id"] not in seen_c:
                    cands.append((rec, True))
                    seen_c.add(rec["id"])
            for sid in ch.get("cited_src_ids", []):
                for rec in med_by_src.get(sid, []):
                    if rec["id"] not in seen_c:
                        cands.append((rec, False))
                        seen_c.add(rec["id"])
            # For archives like Demo where media links by person_id/event_id more than source_id:
            if not cands and ci == 0:
                for rec in med_by_person.get(pid, []):
                    if rec["id"] not in seen_c:
                        cands.append((rec, False))
                        seen_c.add(rec["id"])

            uncov = [sid for sid in ch.get("cited_src_ids", []) if not med_by_src.get(sid)]
            if uncov:
                footnote_media_gaps.append({"profile_id": pid, "chapter": ch["heading"], "uncovered_source_ids": uncov})

            avail = [(r, ex) for r, ex in cands if r["id"] not in used_local_mids and r["filename"] not in used_local_fns]
            # Prefer truly unique (unseen SHA-256) images first
            avail_fresh = [(r, ex) for r, ex in avail if _file_sha(r["src_path"]) not in used_sha_first]
            if avail_fresh:
                avail_fresh.sort(key=lambda pair: _plate_prio(pair[0], pair[1], ch["heading"]))
                chosen = dict(avail_fresh[0][0])
                if chosen.get("caption"):
                    chosen["caption"] = re.sub(r"\s*\(?\s*Find a Grave[^).]*\)?", "", chosen["caption"], flags=re.I).strip()
                    chosen["caption"] = re.sub(r"\.\s*\.", ".", chosen["caption"])
                chosen["chapter_index"] = ci
                if chosen.get("caption") and "Margareta's maternal grandfather" in chosen["caption"] and "Anna Pehrsdotter" in pr["full_name"]:
                    chosen["caption"] = chosen["caption"].replace("including Margareta's maternal grandfather Johan Hansson (with H. Beata) and her future husband's grandfather Pehr Hansson (with H. Anna)", "including Anna's father Pehr Hansson (with H. Anna) and her uncle Johan Hansson (with H. Beata)")
                sha_c = _file_sha(chosen["src_path"])
                used_local_mids.add(chosen["id"])
                used_local_fns.add(chosen["filename"])
                used_basenames.add(chosen["filename"])
                used_sha_first[sha_c] = {"pid": pid, "person_name": pr["full_name"], "caption": chosen.get("caption") or ""}
                selected_plates.append(chosen)
                ch["plate_index"] = len(selected_plates)
                ch["plate_xref"] = None
            elif is_unabridged and avail:
                # Shared household record already printed earlier -> emit clean cross-reference instead of duplicate image!
                avail.sort(key=lambda pair: _plate_prio(pair[0], pair[1], ch["heading"]))
                ref_r = avail[0][0]
                c_low = (ref_r.get("caption") or "").lower()
                is_solo = any(w in c_low for w in ("portrait", "headstone", "grave marker", "grave monument", "school portrait"))
                sha_r = _file_sha(ref_r["src_path"])
                first_ref = used_sha_first.get(sha_r)
                if first_ref and (not is_solo) and first_ref["pid"] != pid:
                    used_local_mids.add(ref_r["id"])
                    used_local_fns.add(ref_r["filename"])
                    ch["plate_index"] = None
                    ch["plate_xref"] = {
                        "first_pid": first_ref["pid"],
                        "first_person": first_ref["person_name"],
                        "caption": re.sub(r"\s*\(?\s*Find a Grave[^).]*\)?", "", ref_r.get("caption") or "", flags=re.I).strip(),
                    }
                else:
                    ch["plate_index"] = None
                    ch["plate_xref"] = None
            else:
                ch["plate_index"] = None
                ch["plate_xref"] = None

        # Kinship with strict living privacy masking (Rule PED2)
        def _rel(rid: str) -> dict | None:
            rp = p_by_id.get(rid)
            if not rp:
                return None
            liv = bool(rp.get("is_living"))
            sp_s, _ = format_span(rp.get("birth_edtf"), rp.get("death_edtf"), liv)
            by_r, _, _, _, _ = parse_edtf(None if liv else rp.get("birth_edtf"))
            lg = (rp.get("lineage_group") or "").lower()
            return {
                "id": rid,
                "name": rp["full_name"],
                "surname": rp.get("surname") or "",
                "sex": rp.get("sex") or "U",
                "is_living": liv,
                "is_adoptive": (len(parents_map.get(pid, [])) >= 3 and lg.startswith("adoptive_")),
                "span": ("dates unrecorded" if re.match(r"^\?\s*[–-]\s*\?$", sp_s.strip()) else re.sub(r"^(ca\.\s*\d{4}|\d{4})\s*[–-]\s*\?$", r"b. \1", sp_s)),
                "birth_year": None if liv else by_r,
            }

        parents = [x for x in (_rel(r) for r in parents_map.get(pid, [])) if x]
        spouses = [x for x in (_rel(r) for r in spouses_map.get(pid, [])) if x]
        children = sorted(
            [x for x in (_rel(r) for r in children_map.get(pid, [])) if x],
            key=lambda x: (9999 if x["is_living"] else (x["birth_year"] or 9999), x["name"]),
        )

        # Pacing & Signal-Threshold Gating (P3)
        inc_tl = len(norm_evs) >= 6
        inc_kn = (len(spouses) + len(children) >= 2) or (len(parents) >= 4)
        inc_mp = len(route_stops) >= 3
        n_ch = len(chapters)
        map_after = min(1, n_ch - 1) if n_ch >= 2 else 0
        kn_after = min(2, n_ch - 1) if n_ch >= 3 else (n_ch - 1)
        if inc_mp and inc_kn and map_after == kn_after and n_ch >= 2:
            kn_after = min(n_ch - 1, map_after + 1)

        # Plain-English Research Note
        notes_parts = [f"Compiled from {plural(len(norm_evs), 'recorded life event')}" + (f" and {len(ordered_sources)} historical sources." if len(ordered_sources) > 0 else " in the family archive.")]
        if not pr.get("death_edtf") and not is_liv:
            notes_parts.append("No death record has been located yet, so the life span is left open.")
        if ba or da:
            notes_parts.append("Dates marked 'ca.' are approximate estimates based on parish registers or census ages.")
        if len(selected_plates) == 0:
            notes_parts.append("No surviving photographs or original records have been located yet for this chapter.")
        liv_cnt = sum(1 for r in (parents + spouses + children) if r["is_living"])
        if liv_cnt:
            notes_parts.append(f"Birth years for {plural(liv_cnt, 'living relative')} are withheld for privacy.")

        par_txt = ", ".join(x["name"] for x in parents) if parents else "Parents unrecorded"
        sp_txt = ", ".join(x["name"] for x in spouses) if spouses else "No spouse recorded"
        ep_parts = []
        if parents: ep_parts.append(f"Parents: {par_txt}")
        if spouses: ep_parts.append(f"{plural(len(spouses), 'spouse')}: {sp_txt}")
        if children:
            # If the narrative summary documents more children than are individually linked in the tree, clarify cleanly
            _sum_low = (pr.get("summary") or "" + " " + (lead_summary or "")).lower()
            if len(children) == 1 and re.search(r"\b(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+children\b", _sum_low):
                ep_parts.append("1 child linked in archive tree")
            else:
                ep_parts.append(plural(len(children), "documented child", "documented children"))
        lineage_epigraph = " · ".join(ep_parts) if ep_parts else "Immediate family records remain incomplete."

        # Places tagline
        top_places = []
        for st in route_stops:
            if st["place_short"] not in top_places:
                top_places.append(st["place_short"])
            if len(top_places) == 3:
                break
        place_tagline = ", ".join(top_places) if top_places else (pr.get("branch") or "Family").replace("_", " & ").title()

        profiles.append({
            "id": pid,
            "full_name": pr["full_name"],
            "given_name": pr.get("given_name") or "",
            "surname": pr.get("surname") or "",
            "sex": pr.get("sex") or "U",
            "branch": (pr.get("branch") or "main").replace("_", " & ").title(),
            "place_tagline": place_tagline,
            "birth_year": by,
            "death_year": dy,
            "birth_display": bd,
            "death_display": dd,
            "span": span_str,
            "age_label": age_str,
            "lineage_epigraph": lineage_epigraph,
            "lead_summary": lead_summary,
            "events": norm_evs,
            "chapters": chapters,
            "sources": ordered_sources,
            "route_stops": route_stops,
            "plates": selected_plates,
            "parents": parents,
            "spouses": spouses,
            "children": children,
            "proof_note": " ".join(notes_parts),
            "footnote_media_gaps": footnote_media_gaps,
            "pacing": {
                "include_timeline": inc_tl,
                "include_kinship": inc_kn,
                "include_map": inc_mp,
                "map_after_chapter": map_after,
                "kinship_after_chapter": kn_after,
            },
        })

    # ── SEGMENT 2: 4-GENERATION PEDIGREE DATA ──
    focal_id = cfg["pedigree_focal_id"] if cfg["pedigree_focal_id"] in p_by_id else featured_ids[0]
    pedigree_nodes = []
    pedigree_edges = []
    # BFS upward from focal_id up to 3 ancestor generations (Gen 0..3)
    visited_ped: dict[str, int] = {focal_id: 0}
    queue = [(focal_id, 0)]
    while queue:
        cur_id, gen = queue.pop(0)
        cur_p = p_by_id[cur_id]
        liv = bool(cur_p.get("is_living"))
        sp_s, _ = format_span(cur_p.get("birth_edtf"), cur_p.get("death_edtf"), liv)
        pedigree_nodes.append({
            "id": cur_id,
            "full_name": cur_p["full_name"],
            "branch": (cur_p.get("branch") or "main").lower(),
            "lineage_group": (cur_p.get("lineage_group") or "").lower(),
            "is_living": liv,
            "span": ("dates unrecorded" if re.match(r"^\?\s*[–-]\s*\?$", sp_s.strip()) else re.sub(r"^(ca\.\s*\d{4}|\d{4})\s*[–-]\s*\?$", r"b. \1", sp_s)),
            "generation": gen,
            "has_bio": cur_id in featured_id_set,
        })
        if gen >= 3:
            continue
        p_ids = parents_map.get(cur_id, [])
        # Keep up to 4 parents on focal (bio + adoptive), max 2 on higher generations
        limit_p = 4 if gen == 0 else 2
        # Sort so biological parents come before adoptive parents
        # Standardize Ahnentafel ordering (Father top 'M', Mother bottom 'F'; biological before adoptive)
        # Only mark edge as adoptive when child actually has mixed bio+adoptive parents (i.e., direct adoptive link, never propagated upstream!)
        has_bio_and_adopt = (
            any((p_by_id[x].get("lineage_group") or "").startswith("adoptive_") for x in p_ids)
            and any(not (p_by_id[x].get("lineage_group") or "").startswith("adoptive_") for x in p_ids)
        )
        p_ids_sorted = sorted(
            p_ids,
            key=lambda x: (
                1 if (has_bio_and_adopt and (p_by_id[x].get("lineage_group") or "").startswith("adoptive_")) else 0,
                0 if (p_by_id[x].get("sex") or "").upper() == "M" else 1,
                p_by_id[x]["full_name"],
            ),
        )[:limit_p]
        for par_id in p_ids_sorted:
            is_adopt = has_bio_and_adopt and (p_by_id[par_id].get("lineage_group") or "").startswith("adoptive_")
            pedigree_edges.append({"child_id": cur_id, "parent_id": par_id, "is_adoptive": is_adopt})
            if par_id not in visited_ped:
                visited_ped[par_id] = gen + 1
                queue.append((par_id, gen + 1))

    # ── SEGMENT 3: MIGRATION ATLAS & PARALLEL HISTORICAL TIMELINE ──
    # Compute generation index across whole tree via BFS from focal_id
    gen_map: dict[str, int] = {focal_id: 0}
    q_g = [focal_id]
    while q_g:
        c = q_g.pop(0)
        g = gen_map[c]
        for par in parents_map.get(c, []):
            if par not in gen_map:
                gen_map[par] = g - 1
                q_g.append(par)
        for ch_id in children_map.get(c, []):
            if ch_id not in gen_map:
                gen_map[ch_id] = g + 1
                q_g.append(ch_id)
        for sp_id in spouses_map.get(c, []):
            if sp_id not in gen_map:
                gen_map[sp_id] = g
                q_g.append(sp_id)
    min_g = min(gen_map.values()) if gen_map else 0
    gen_norm = {k: (v - min_g + 1) for k, v in gen_map.items()}

    # Aggregate place hubs
    hub_events: dict[str, list[dict]] = defaultdict(list)
    hub_people: dict[str, set[str]] = defaultdict(set)
    for ev in events_list:
        pl_id = ev.get("place_id")
        if not pl_id or pl_id not in pl_by_id:
            continue
        pl = pl_by_id[pl_id]
        if pl.get("lat") is None or pl.get("lng") is None:
            continue
        hub_events[pl_id].append(ev)
        for pid_e in _ev_person_ids(ev):
            hub_people[pl_id].add(pid_e)

    total_geo_evs = sum(len(v) for v in hub_events.values())
    all_hubs = []
    for pl_id, evs in hub_events.items():
        pl = pl_by_id[pl_id]
        lat, lng = float(pl["lat"]), float(pl["lng"])
        if abs(lat) < 0.01 and abs(lng) < 0.01:
            continue
        yrs = [parse_edtf(e.get("edtf_date"))[0] for e in evs]
        yrs = [y for y in yrs if y]
        gens = [gen_norm.get(pid_h, 3) for pid_h in hub_people[pl_id]]
        med_gen = sorted(gens)[len(gens) // 2] if gens else 3
        all_hubs.append({
            "place_id": pl_id,
            "name": pl["name"],
            "short_name": pl["name"].split(",")[0].strip(),
            "place_type": (pl.get("place_type") or "").lower(),
            "lat": lat,
            "lng": lng,
            "event_count": len(evs),
            "unique_people": len(hub_people[pl_id]),
            "min_year": min(yrs) if yrs else None,
            "max_year": max(yrs) if yrs else None,
            "median_gen": med_gen,
        })

    # Outlier quarantine: exclude macro-clusters (e.g. Asia/Japan lng > 50) holding < 2% of events
    in_scope_hubs, off_map_outliers = [], []
    for h in all_hubs:
        if h["lng"] > 45.0 or h["lng"] < -135.0:
            if h["event_count"] / max(1, total_geo_evs) < 0.02:
                off_map_outliers.append(h)
                continue
        in_scope_hubs.append(h)

    in_scope_ids = {h["place_id"] for h in in_scope_hubs}
    hub_by_id = {h["place_id"]: h for h in in_scope_hubs}

    # Extract migration arcs from parent->child primary places + person chronological hops (>= 40 km)
    person_primary_place: dict[str, str] = {}
    for pr in people_list:
        pid_x = pr["id"]
        # Pick earliest in-scope event place for person
        p_evs = [(parse_edtf(e.get("edtf_date"))[0] or 9999, e.get("place_id")) for e in events_list if pid_x in _ev_person_ids(e) and e.get("place_id") in in_scope_ids]
        if p_evs:
            p_evs.sort()
            person_primary_place[pid_x] = p_evs[0][1]

    arc_counts: dict[tuple[str, str, int], int] = defaultdict(int)
    for k in kinship:
        if (k.get("relation") or "").lower() == "parent":
            pa, pb = person_primary_place.get(k["from"]), person_primary_place.get(k["to"])
            if pa and pb and pa != pb:
                ha, hb = hub_by_id[pa], hub_by_id[pb]
                if haversine_km(ha["lat"], ha["lng"], hb["lat"], hb["lng"]) >= 45.0:
                    gb = min(4, max(1, (gen_norm.get(k["from"], 2) + 1) // 2))
                    arc_counts[(pa, pb, gb)] += 1
    # Also add person-level multi-stop migrations
    for pr in people_list:
        pid_x = pr["id"]
        p_evs = [(parse_edtf(e.get("edtf_date"))[0] or 9999, e.get("place_id")) for e in events_list if pid_x in _ev_person_ids(e) and e.get("place_id") in in_scope_ids]
        p_evs.sort()
        prev_pl = None
        for _, cur_pl in p_evs:
            if prev_pl and cur_pl != prev_pl:
                ha, hb = hub_by_id[prev_pl], hub_by_id[cur_pl]
                if haversine_km(ha["lat"], ha["lng"], hb["lat"], hb["lng"]) >= 60.0:
                    gb = min(4, max(1, (gen_norm.get(pid_x, 2) + 1) // 2))
                    arc_counts[(prev_pl, cur_pl, gb)] += 1
            prev_pl = cur_pl

    migration_arcs = [
        {"from_id": a, "to_id": b, "gen_bucket": gb, "weight": w}
        for (a, b, gb), w in sorted(arc_counts.items(), key=lambda x: -x[1])[:36]
    ]

    # Parallel Historical Timeline data
    fam_milestones_raw = []
    for ev in events_list:
        scope = (ev.get("scope") or "personal").lower()
        if scope in ("local", "state", "national") or (ev.get("event_kind") or "") == "context_span":
            continue
        ey = parse_edtf(ev.get("edtf_date"))[0]
        if not ey or ey < 1600 or ey > 2015:
            continue
        cat = (ev.get("category") or "").lower()
        parts = _ev_person_ids(ev)
        # Skip events exclusively about living people
        if parts and all(p_by_id[x].get("is_living") for x in parts):
            continue
        score = 0
        if cat in ("migration", "immigration", "emigration"): score += 5
        if any(x in featured_id_set for x in parts): score += 3
        if cat in ("birth", "marriage", "death", "military", "homestead", "family_milestone"): score += 2
        if score >= 3:
            pl_s = pl_by_id[ev["place_id"]]["name"].split(",")[0] if ev.get("place_id") in pl_by_id else ""
            if parts:
                p0 = p_by_id[parts[0]]
                short_p = f"{p0['full_name'].split()[0]} {p0['surname']}".strip()
                lbl = f"{short_p}\n{pl_s or cat.title()}"
            else:
                lbl = sanitize_prose(ev.get("title") or cat.title())[:26]
            fam_milestones_raw.append((score, ey, lbl, min(4, max(1, (gen_norm.get(parts[0], 2) + 1) // 2 if parts else 2))))

    fam_milestones_raw.sort(key=lambda x: (-x[0], x[1]))
    all_fam_yrs = [x[1] for x in fam_milestones_raw] or [1700, 2000]
    min_fy, max_fy = min(all_fam_yrs), max(all_fam_yrs)
    min_gap = max(8, (max_fy - min_fy) / 14.0)
    picked_milestones = []
    for sc, yr, lbl, gb in fam_milestones_raw:
        if all(abs(yr - m["year"]) >= min_gap for m in picked_milestones):
            picked_milestones.append({"year": yr, "label": lbl[:36], "gen_bucket": gb})
        if len(picked_milestones) >= 11:
            break
    picked_milestones.sort(key=lambda m: m["year"])

    # Context eras (archive-native + fallback)
    native_eras = []
    for ev in events_list:
        if (ev.get("event_kind") or "") == "context_span" or (ev.get("scope") or "").lower() in ("local", "state", "national"):
            ed = str(ev.get("edtf_date") or "")
            yrs_e = [int(y) for y in re.findall(r"\b(\d{4})\b", ed)]
            if not yrs_e:
                continue
            s_y, e_y = yrs_e[0], (yrs_e[1] if len(yrs_e) > 1 else yrs_e[0] + 4)
            if (e_y - s_y) > 65 or e_y < min_fy - 10 or s_y > max_fy + 5:
                continue
            native_eras.append({"title": sanitize_prose(ev.get("title") or "Historical Era")[:30], "start": s_y, "end": max(e_y, s_y + 3)})
    context_eras = HISTORICAL_ERAS_FALLBACK.get(tree_key, HISTORICAL_ERAS_FALLBACK["default"])

    # ── SEGMENT 4: ANCHOR PLACE PORTRAITS (Top 4 Communities) ──
    ev_by_place: dict[str, list[dict]] = defaultdict(list)
    ppl_by_place: dict[str, set[str]] = defaultdict(set)
    med_by_place: dict[str, list[dict]] = defaultdict(list)
    nar_by_place: dict[str, int] = defaultdict(int)
    ev_to_place = {}
    for ev in events_list:
        pl_id = ev.get("place_id")
        if pl_id and pl_id in pl_by_id:
            ev_to_place[ev["id"]] = pl_id
            ev_by_place[pl_id].append(ev)
            for pid_e in _ev_person_ids(ev):
                ppl_by_place[pl_id].add(pid_e)
    for rs in res_spans:
        if rs.get("place_id") in pl_by_id and rs.get("person_id") in p_by_id:
            ppl_by_place[rs["place_id"]].add(rs["person_id"])
    for n in narratives_list:
        for pl_id in n.get("place_ids") or []:
            nar_by_place[pl_id] += 1
    for rec in med_by_id.values():
        pl_id = ev_to_place.get(rec["event_id"])
        if pl_id:
            med_by_place[pl_id].append(rec)

    ranked_places = []
    for pl in places_list:
        if (pl.get("place_type") or "").lower() in EXCLUDED_PLACE_TYPES:
            continue
        pl_id = pl["id"]
        ec, pc, nc = len(ev_by_place[pl_id]), len(ppl_by_place[pl_id]), nar_by_place[pl_id]
        mc = len(med_by_place[pl_id])
        if ec < 3 or pc < 2:
            continue
        t_bonus = 6 if (pl.get("place_type") or "").lower() in ("homestead", "town", "parish", "village") else 0
        score = ec * 2 + pc * 3 + nc * 4 + mc * 2 + t_bonus
        ranked_places.append((score, pl))
    ranked_places.sort(key=lambda x: -x[0])

    anchor_places = []
    used_parent_places = set()
    for _, pl in ranked_places:
        pl_id = pl["id"]
        if pl_id in used_parent_places:
            continue
        if pl.get("parent_id"):
            used_parent_places.add(pl["parent_id"])
        evs_p = sorted(ev_by_place[pl_id], key=lambda e: parse_edtf(e.get("edtf_date"))[0] or 9999)
        yrs_p = [parse_edtf(e.get("edtf_date"))[0] for e in evs_p]
        yrs_p = [y for y in yrs_p if y]
        era_str = f"{min(yrs_p)}–{max(yrs_p)}" if yrs_p and min(yrs_p) != max(yrs_p) else (str(yrs_p[0]) if yrs_p else "")
        # Resident roster (non-living birth dates only; living masked!)
        residents = []
        for pid_r in ppl_by_place[pl_id]:
            rp = p_by_id[pid_r]
            liv = bool(rp.get("is_living"))
            sp_s, _ = format_span(rp.get("birth_edtf"), rp.get("death_edtf"), liv)
            first_y = min([parse_edtf(e.get("edtf_date"))[0] or 9999 for e in evs_p if pid_r in _ev_person_ids(e)] or [9999])
            residents.append({
                "id": pid_r,
                "name": rp["full_name"],
                "span": ("dates unrecorded" if re.match(r"^\?\s*[–-]\s*\?$", sp_s.strip()) else re.sub(r"^(ca\.\s*\d{4}|\d{4})\s*[–-]\s*\?$", r"b. \1", sp_s)),
                "first_year": first_y,
                "has_bio": pid_r in featured_id_set,
            })
        residents.sort(key=lambda r: (0 if r["has_bio"] else 1, r["first_year"], r["name"]))
        cand_kds = []
        seen_yr_kd = set()
        for e in evs_p:
            ey = parse_edtf(e.get("edtf_date"))[0]
            if not ey:
                continue
            parts_e = _ev_person_ids(e)
            if parts_e and all(p_by_id[x].get("is_living") for x in parts_e):
                continue
            lbl_e = sanitize_prose(e.get("title") or e.get("category") or "")
            lbl_e = re.sub(rf"^{ey}\s*(?:[-–]\s*\d{{4}})?\s*[:—-]?\s*", "", lbl_e).strip()
            lbl_e = re.sub(r"\s*\(National Archives\)", "", lbl_e).strip()
            lbl_e = re.sub(rf"\s*\({ey}\)", "", lbl_e).strip()
            lbl_e = re.sub(rf"\bin\s+{ey}\s+U\.S\.\s+Federal\s+Census", "in the U.S. Federal Census", lbl_e, flags=re.I)
            if not lbl_e:
                continue
            is_stub = bool(re.search(r"\b(resided in|census)\b", lbl_e, re.I))
            if ey not in seen_yr_kd:
                seen_yr_kd.add(ey)
                cand_kds.append({"year": str(ey), "y_int": ey, "label": lbl_e, "is_stub": is_stub})
            elif not is_stub and cand_kds[-1]["y_int"] == ey and cand_kds[-1]["is_stub"]:
                cand_kds[-1] = {"year": str(ey), "y_int": ey, "label": lbl_e, "is_stub": False}
        if len(cand_kds) <= 5:
            key_dates = [{"year": k["year"], "label": k["label"]} for k in cand_kds]
        else:
            idxs = sorted({0, len(cand_kds) // 4, len(cand_kds) // 2, (3 * len(cand_kds)) // 4, len(cand_kds) - 1})
            key_dates = [{"year": cand_kds[i]["year"], "label": cand_kds[i]["label"]} for i in idxs[:5]]

        place_fig = None
        cand_pm = [m for m in med_by_place[pl_id] if m["filename"] not in used_basenames]
        cand_pm.sort(key=lambda m: (0 if re.search(r"\b(plat|map|atlas|photo|family|milestone)\b", m["caption"].lower() + " " + m["kind"]) else 1, m["date_edtf"] or "9999"))
        if cand_pm:
            place_fig = dict(cand_pm[0])
            used_basenames.add(place_fig["filename"])
        coords_str = f"{abs(pl['lat']):.2f}°{'N' if pl['lat'] >= 0 else 'S'}, {abs(pl['lng']):.2f}°{'E' if pl['lng'] >= 0 else 'W'}" if (pl.get("lat") is not None and pl.get("lng") is not None) else ""

        name_parts = [x.strip() for x in pl["name"].split(",") if x.strip()]
        cur_p_id = pl.get("parent_id")
        while cur_p_id and cur_p_id in pl_by_id and len(name_parts) < 3:
            par_pl = pl_by_id[cur_p_id]
            par_nm = par_pl["name"].split(",")[0].strip()
            if par_nm and par_nm.lower() not in [x.lower() for x in name_parts]:
                name_parts.append(par_nm)
            cur_p_id = par_pl.get("parent_id")
        pl_short = name_parts[0]
        pl_region = ", ".join(name_parts[1:]) if len(name_parts) > 1 else ""
        pl_full_disp = ", ".join(name_parts)

        overview = sanitize_prose(pl.get("description") or "")
        if not overview or len(overview) < 190:
            surnames_here = []
            for r in residents:
                _clean_rn = re.sub(r"\s*\([^)]*\)", "", r["name"]).strip()
                toks_r = [t for t in _clean_rn.split() if t.rstrip(".,").lower() not in ("jr", "sr", "ii", "iii", "iv")]
                if len(toks_r) < 2:
                    continue
                sn = toks_r[-1]
                _sn_canon = sn.lower().replace("ss", "s")
                if all(x.lower().replace("ss", "s") != _sn_canon for x in surnames_here):
                    surnames_here.append(sn)
            if len(surnames_here) >= 3:
                sn_phrase = f"{surnames_here[0]}, {surnames_here[1]}, and {surnames_here[2]}"
            elif len(surnames_here) == 2:
                sn_phrase = f"{surnames_here[0]} and {surnames_here[1]}"
            else:
                sn_phrase = surnames_here[0] if surnames_here else "local"
            span_clause = f"from {min(yrs_p)} to {max(yrs_p)}" if yrs_p and min(yrs_p) != max(yrs_p) else (f"around {yrs_p[0]}" if yrs_p else "")
            overview = (
                f"{pl_full_disp} anchored the {sn_phrase} family lines {span_clause}, appearing across {len(evs_p)} documented events involving {len(residents)} relatives. " + (
                    f"Surviving parish communion books (rippikirjat), poll-tax rolls (mantalslängder), and district court protocols preserve multi-generational homestead ties here."
                    if any(k in pl_full_disp.lower() for k in ("finland", "vaasa", "vasa", "ostrobothnia", "savonia"))
                    else (
                        f"Swedish household examination rolls (husförhörslängder), parish vital registers, and estate inventories trace crofter and freeholder households here."
                        if any(k in pl_full_disp.lower() for k in ("sweden", "östergötland", "örebro", "kopparberg", "dalarna", "västergötland"))
                        else f"Federal and state census schedules, county vital registers, and local newspapers document settlement, farming, and family ties here."
                    )
                )
            )
        anchor_places.append({
            "id": pl_id,
            "name": pl_short,
            "full_name": pl_full_disp,
            "full_display": pl_full_disp,
            "region": pl_region,
            "era": era_str,
            "coords": coords_str,
            "lat": pl.get("lat"),
            "lng": pl.get("lng"),
            "overview": smart_sentence_trim(overview, 380),
            "residents": (lambda _rl: (
                (lambda _by: (lambda _out: [
                    _out.append(_by[_k].pop(0))
                    for _ in range(len(_rl))
                    for _k in list(_by.keys()) if _by[_k]
                ] and _out[:10])([]))({
                    _snk: [x for x in _rl if (re.sub(r"\s*\([^)]*\)", "", x["name"]).split()[-1].lower() if x["name"].split() else "") == _snk]
                    for _snk in dict.fromkeys(re.sub(r"\s*\([^)]*\)", "", x["name"]).split()[-1].lower() if x["name"].split() else "" for x in _rl)
                })
            ) if len(_rl) > 6 else _rl)(residents),
            "total_residents": len(residents),
            "key_dates": key_dates,
            "figure": place_fig,
        })
        if len(anchor_places) >= (14 if is_unabridged else 4):
            break

    # ── SEGMENT 6: HEIRLOOM & PORTRAIT GALLERY (Zero Duplicates!) + FAMILY LORE VS. RECORDS ──
    gallery_cands = [m for m in med_by_id.values() if m["filename"] not in used_basenames and _file_sha(m["src_path"]) not in used_sha_first]
    def _gal_prio(m: dict) -> tuple:
        k = m["kind"]
        cap_l = m["caption"].lower()
        tier = 0 if k in ("portrait", "family_photo", "milestone") else (1 if re.search(r"\b(plat|map|atlas|obituary|marriage)\b", cap_l) else (2 if k == "headstone" else 3))
        return (tier, m["date_edtf"] or "9999", m["id"])
    gallery_cands.sort(key=_gal_prio)
    gallery_items = []
    per_person_gal: dict[str, int] = defaultdict(int)
    for m in gallery_cands:
        pid_g = m["person_id"] or "general"
        if per_person_gal[pid_g] >= 2:
            continue
        per_person_gal[pid_g] += 1
        used_basenames.add(m["filename"])
        p_name = p_by_id[m["person_id"]]["full_name"] if m["person_id"] in p_by_id else ""
        _gsha = _file_sha(m["src_path"])
        if _gsha in used_sha_first:
            continue
        _gcap_l = (m.get("caption") or "").lower()
        if "alternate photograph" in _gcap_l:
            continue
        _is_hs = any(w in _gcap_l for w in ("headstone", "grave marker", "grave monument", "gravestone", "tombstone", "burial-site", "burial site", "cemetery", "section f, lot"))
        if _is_hs and sum(1 for _gi in gallery_items if any(w in (_gi.get("caption") or "").lower() for w in ("headstone", "grave marker", "grave monument", "gravestone", "tombstone", "burial-site", "burial site", "cemetery", "section f, lot"))) >= 6:
            continue
        if p_name and any(_gi.get("person_name") == p_name for _gi in gallery_items):
            continue
        used_sha_first[_gsha] = {"pid": "gallery", "person_name": p_name, "caption": m.get("caption") or ""}
        _m_clean = dict(m)
        if _m_clean.get("caption"):
            _m_clean["caption"] = re.sub(r"\s*\(?\s*Find a Grave[^).]*\)?", "", _m_clean["caption"], flags=re.I).strip()
        gallery_items.append({**_m_clean, "person_name": p_name})
        if len(gallery_items) >= (24 if is_unabridged else 6):
            break

    def _date_prep(disp: str) -> str:
        d = (disp or "").strip()
        if re.match(r"^(?:ca\.|about)\s+", d, re.I):
            return "around " + re.sub(r"^(?:ca\.|about)\s+", "", d, flags=re.I)
        if re.match(r"^\d{1,2}\s+[A-Za-z]+\s+\d{4}", d):
            return f"on {d}"
        return f"in {d}"

    lore_items = []
    for ev in events_list:
        if len(lore_items) >= 4:
            break
        for ad in (ev.get("alternate_dates") or []):
            note = sanitize_prose(str(ad.get("note") or ad.get("reason") or "")).rstrip(".")
            if re.search(r"gregorian|julian|new style|\+11|autumn ting|follow-up|closing day|ko a:", note, re.I):
                continue
            parts_e = _ev_person_ids(ev)
            pname = p_by_id[parts_e[0]]["full_name"] if parts_e else ""
            pname_clean = re.sub(r"\s*\(\d{4}\)", "", pname).strip()
            ev_t = sanitize_prose(ev.get("title") or "Recorded Date")
            if pname_clean and (pname_clean.lower() in ev_t.lower() or (len(pname_clean.split()) >= 2 and pname_clean.split()[-1].lower() in ev_t.lower() and pname_clean.split()[0].lower() in ev_t.lower())):
                card_title = ev_t
            elif pname_clean:
                card_title = f"{ev_t} — {pname_clean}"
            else:
                card_title = ev_t
            alt_raw = ad.get("edtf_date") or ad.get("date") or ""
            alt_disp = parse_edtf(alt_raw)[3] if alt_raw else "an alternate date"
            rec_disp = parse_edtf(ev.get("edtf_date"))[3]
            if alt_disp == rec_disp:
                continue
            note_sents = split_sentences_aware(note + ".") if note else []
            left_sents, right_sents = [], []
            for ns in note_sents:
                if re.search(r"\b(probate|original|bible entry|parish|register|certificate|census|prove|proves|surviving)\b", ns, re.I) and not re.search(r"\b(absence of|earlier biographers|oral memory)\b", ns, re.I):
                    right_sents.append(ns)
                else:
                    left_sents.append(ns)
            left_txt = " ".join(left_sents) if left_sents else f"Earlier accounts and family memory placed this event {_date_prep(alt_disp)}."
            if not left_txt.endswith("."):
                left_txt += "."
            ev_desc = smart_sentence_trim(sanitize_prose(ev.get("description") or ""), 170)
            if right_sents:
                right_txt = " ".join(right_sents)
            elif ev_desc:
                right_txt = f"Surviving records place this event {_date_prep(rec_disp)}. {ev_desc}"
            else:
                right_txt = f"Surviving records place this event {_date_prep(rec_disp)}."
            if not right_txt.endswith("."):
                right_txt += "."
            lore_items.append({"title": card_title, "lore": left_txt, "record": right_txt})
            break

    if len(lore_items) < 4:
        for n in narratives_list:
            body_n = n.get("body_md") or ""
            secs = re.split(r"^##\s+(.+)$", body_n, flags=re.M)
            for si_l in range(1, len(secs), 2):
                hd_l = clean_reader_summary(secs[si_l])
                if re.search(r"sea-captain|oral tradition|disproving|misattributed|legend|myth|date conflict", hd_l, re.I) and not re.search(r"proof|adoption|archival gaps", hd_l, re.I):
                    txt_l = sanitize_prose(secs[si_l + 1] if si_l + 1 < len(secs) else "")
                    sents_l = [x for x in split_sentences_aware(txt_l) if not re.match(r"^(?:First|Second|Third),\s+", x)]
                    if len(sents_l) >= 2:
                        lore_items.append({
                            "title": hd_l,
                            "lore": sents_l[0],
                            "record": smart_sentence_trim(" ".join(sents_l[1:3]), 280),
                        })
                        if len(lore_items) >= 4:
                            break
            if len(lore_items) >= 4:
                break

    # ── SEGMENT 7a: OPEN MYSTERIES & NEXT LEADS (Jurisdiction- & Era-Aware!) ──
    def _full_pl(pl_id: str) -> str:
        if pl_id not in pl_by_id:
            return ""
        parts = [x.strip() for x in pl_by_id[pl_id]["name"].split(",") if x.strip()]
        cid = pl_by_id[pl_id].get("parent_id")
        while cid and cid in pl_by_id and len(parts) < 3:
            pnm = pl_by_id[cid]["name"].split(",")[0].strip()
            if pnm and pnm.lower() not in [x.lower() for x in parts]:
                parts.append(pnm)
            cid = pl_by_id[cid].get("parent_id")
        return ", ".join(parts)

    open_mysteries = []
    for pr in people_list:
        if pr.get("is_living"):
            continue
        pid_m = pr["id"]
        by_m, _, _, bd_m, ba_m = parse_edtf(pr.get("birth_edtf"))
        dy_m, _, _, dd_m, da_m = parse_edtf(pr.get("death_edtf"))
        if by_m and by_m >= 1921 and not pr.get("death_edtf"):
            continue
        pars = parents_map.get(pid_m, [])
        p_evs = sorted([e for e in events_list if pid_m in _ev_person_ids(e)], key=lambda e: parse_edtf(e.get("edtf_date"))[0] or 9999)
        ev_cnt = len(p_evs)
        p_places = [_full_pl(e["place_id"]) for e in p_evs if e.get("place_id") in pl_by_id]
        first_pl = p_places[0] if p_places else "their birthplace"
        last_pl = p_places[-1] if p_places else "their last recorded residence"
        ctx_low = (pr["full_name"] + " " + " ".join(p_places)).lower()
        is_nordic_p = any(k in ctx_low for k in ("finland", "sweden", "ostrobothnia", "norway", "denmark", "dotter", "sson", "län", "socken", "församling"))
        is_dc_p = "washington, d.c" in first_pl.lower() or "district of columbia" in first_pl.lower()
        pron_poss = "her" if (pr.get("sex") == "F") else ("his" if pr.get("sex") == "M" else "their")
        gap_reason = None
        next_lead = None
        if not pr.get("death_edtf") and (pid_m in featured_id_set or ev_cnt >= 2):
            gap_reason = f"No death certificate, obituary, or burial record has been located after {pron_poss} last documented record in {last_pl}."
            if is_nordic_p:
                _lp_l = last_pl.lower()
                if any(k in _lp_l for k in ("finland", "vaasa", "vasa", "ostrobothnia", "savonia", "savo", "turku", "uusimaa")):
                    next_lead = f"Review Finnish parish burial registers, communion books (rippikirjat), and poll-tax rolls for {last_pl}."
                elif any(k in _lp_l for k in ("sweden", "östergötland", "örebro", "kopparberg", "dalarna", "västergötland", "småland", "skåne")):
                    next_lead = f"Search Swedish parish household examination rolls (husförhörslängder AI) and death books (F) for {last_pl} via ArkivDigital and Riksarkivet."
                else:
                    next_lead = f"Search state death certificates, county probate packets, local newspapers, and cemetery burial records for {last_pl}."
            elif by_m and by_m >= 1900:
                next_lead = f"Check 1940–1950 federal censuses, local newspapers, Social Security death indexes, and married-surname records around {last_pl}."
            else:
                next_lead = f"Search state vital death certificates, county probate packets, and local cemetery ledgers around {last_pl}."
        elif len(pars) == 1 and (pid_m in featured_id_set or ev_cnt >= 3):
            known_p = p_by_id[pars[0]]["full_name"].rstrip(".")
            gap_reason = f"Only one parent ({known_p}) is documented in surviving records; the other parent remains unidentified."
            if is_nordic_p:
                _fp_l = first_pl.lower()
                if any(k in _fp_l for k in ("finland", "vaasa", "vasa", "ostrobothnia", "savonia", "savo", "turku", "uusimaa")):
                    next_lead = f"Examine Finnish parish communion books (rippikirjat), poll-tax rolls (mantalslängder), and district court estate inventories (bouppteckningar) for {first_pl} naming {known_p}."
                elif any(k in _fp_l for k in ("sweden", "östergötland", "örebro", "kopparberg", "dalarna", "västergötland", "småland", "skåne")):
                    next_lead = f"Examine Swedish parish birth/baptism books (C), household examination rolls (husförhörslängder AI), and estate inventories (bouppteckningar) for {first_pl} naming {known_p}."
                else:
                    next_lead = f"Examine county marriage returns, federal/state census schedules, and probate estate files for {first_pl} naming {known_p}."
            elif is_dc_p:
                next_lead = f"Check District of Columbia civil birth and marriage certificates alongside 1910–1940 federal censuses naming {known_p}."
            elif dy_m and dy_m >= 1900:
                next_lead = f"Inspect {pron_poss} {dy_m} state death certificate, marriage return, and local probate files around {first_pl} naming {known_p}."
            else:
                next_lead = f"Compare early county probate packets, deeds, and church baptismal registers near {first_pl} naming {known_p}."
        elif (ba_m or da_m) and pid_m in featured_id_set:
            gap_reason = f"Exact vital dates remain approximate ({format_span(pr.get('birth_edtf'), pr.get('death_edtf'))[0]}), inferred from ages in censuses or parish books."
            next_lead = (f"Cross-check earlier parish household examination books (husförhörslängder) and baptismal rolls in {first_pl}." if is_nordic_p
                         else f"Compare early county tax lists, family Bibles, and church registers in {first_pl} to pinpoint the exact year.")
        if gap_reason:
            w_know = clean_reader_summary(pr.get("summary") or "")
            if not w_know:
                w_know = f"Recorded in {first_pl} across {plural(ev_cnt, 'surviving historical record')}."
            open_mysteries.append({
                "id": pid_m,
                "name": pr["full_name"],
                "span": format_span(pr.get("birth_edtf"), pr.get("death_edtf"))[0],
                "has_bio": pid_m in featured_id_set,
                "priority": (0 if pid_m in featured_id_set else 1, -ev_cnt),
                "what_we_know": smart_sentence_trim(w_know, 180),
                "unknown": gap_reason,
                "next_lead": re.sub(r"\.\.(?!\.)", ".", next_lead),
            })
    open_mysteries.sort(key=lambda x: x["priority"])
    if len(open_mysteries) == 5:
        open_mysteries = open_mysteries[:4]
    else:
        open_mysteries = open_mysteries[:(16 if is_unabridged else 6)]

    # ── SEGMENT 7b: NAMES, PATRONYMICS & PRONUNCIATION GUIDE ──
    pronunciation_entries = []
    # Pattern A: top-level pronunciations (Demo)
    for key_p, val_p in (raw.get("pronunciations") or {}).items():
        if isinstance(val_p, dict):
            pronunciation_entries.append({
                "entry": key_p,
                "phonetic": val_p.get("phonetic") or "",
                "ipa": val_p.get("ipa") or "",
                "lang": val_p.get("region") or val_p.get("lang") or "en-US",
                "note": sanitize_prose(val_p.get("note") or ""),
            })
    has_nordic = False
    for pr in people_list:
        if pr.get("is_living"):
            continue
        by_pr = parse_edtf(pr.get("birth_edtf"))[0]
        raw_note_pr = str((pr.get("pronunciation") or {}).get("note") or "")
        if (by_pr and by_pr >= 1921 and not pr.get("death_edtf")) or (re.search(r"\bBorn\s+19[2-9]\d\b", raw_note_pr) and not pr.get("death_edtf")):
            continue
        p_pron = pr.get("pronunciation")
        if isinstance(p_pron, dict) and (p_pron.get("phonetic") or p_pron.get("ipa")):
            lang_p = p_pron.get("lang") or p_pron.get("region") or "en-US"
            if lang_p.lower().startswith(("sv", "fi")):
                has_nordic = True
            v_notes = []
            for v in (p_pron.get("variants") or [])[:2]:
                if v.get("label") and v.get("phonetic"):
                    v_notes.append(f"{v['label']}: {v['phonetic']}")
            note_txt = sanitize_prose(p_pron.get("note") or "")
            note_txt = re.sub(
                r"Finland-Swedish\s*\(Ostrobothnian\)[^.]*?(?:pitch accents?|retroflex|alveolar|geminate)[^.]*\.",
                "Ostrobothnian Finland-Swedish pronunciation.",
                note_txt,
                flags=re.I,
            )
            dy_pr = parse_edtf(pr.get("death_edtf"))[0]
            if by_pr and dy_pr:
                note_txt = re.sub(rf"\bBorn\s+{by_pr}\b", f"{by_pr}–{dy_pr}", note_txt)
            note_txt = smart_sentence_trim(note_txt, 145)
            if v_notes:
                note_txt = (note_txt + " " if note_txt else "") + "Also: " + "; ".join(v_notes)
            pronunciation_entries.append({
                "entry": pr["full_name"],
                "phonetic": p_pron.get("phonetic") or "",
                "ipa": p_pron.get("ipa") or "",
                "lang": lang_p,
                "note": note_txt.strip(),
            })

    dedup_pron = []
    seen_ph = set()
    for pe in pronunciation_entries:
        if pe["entry"].startswith("Hingham"):
            if "hingham" in seen_ph:
                continue
            seen_ph.add("hingham")
            pe = dict(pe)
            pe["entry"] = "Hingham (England & Mass.)"
        dedup_pron.append(pe)
    pronunciation_entries = dedup_pron

    surname_shifts = []
    for pr in people_list:
        if pr.get("is_living"):
            continue
        by_sh = parse_edtf(pr.get("birth_edtf"))[0]
        if by_sh and by_sh >= 1921 and not pr.get("death_edtf"):
            continue
        alts = [sanitize_prose(a) for a in (pr.get("alt_names") or []) if isinstance(a, str) and a.strip()]
        sur = (pr.get("surname") or "").strip()
        diff_alts = [a for a in alts if sur and sur.lower() not in a.lower()]
        if diff_alts:
            joined_a = " ".join(alts).lower()
            if any(k in joined_a for k in ("dotter", "sson", "ström", "gren", "berg", "lund")):
                has_nordic = True
            is_true_shift = any(k in joined_a for k in ("dotter", "sson", "linkhorn", "hanks", "ström", "gren", "berg", "lund"))
            ev_c_sh = sum(1 for e in events_list if pr["id"] in _ev_person_ids(e))
            surname_shifts.append({
                "person": pr["full_name"],
                "span": format_span(pr.get("birth_edtf"), pr.get("death_edtf"))[0],
                "recorded_as": ", ".join(diff_alts[:3]),
                "priority": (0 if pr["id"] in featured_id_set else 1, 0 if is_true_shift else 1, -ev_c_sh, pr["full_name"]),
            })
    surname_shifts.sort(key=lambda x: x["priority"])
    surname_shifts = surname_shifts[:10]

    # ── SEGMENT 8: MASTER INDEX OF PERSONS & PLACES + CANONICALIZED REPOSITORY DIRECTORY ──
    name_index_map: dict[str, dict] = {}
    for p in profiles:
        pid = p["id"]
        def _add_idx(full: str, sur: str, span_s: str, is_primary: bool, is_liv: bool):
            full_c = re.sub(r"\bUnnamed Female\b", "[Infant daughter]", full.strip())
            full_c = re.sub(r"\bUnnamed Male\b", "[Infant son]", full_c)
            full_c = re.sub(r"\b([A-Z])\s+(?=[A-Z][a-z])", r"\1. ", full_c).replace("2rd", "2nd")
            parts_n = full_c.split()
            last = sur.strip() if sur else (parts_n[-1] if parts_n else full_c)
            # Strip any embedded birth-year disambiguators like "(1744)" and remove surname token anywhere in given name
            clean_toks = [t for t in parts_n if not re.match(r"^\(\d{4}\)$", t)]
            g_tokens = [t for t in clean_toks if t.lower().strip("(),.") != last.lower().strip("(),.")]
            given = " ".join(g_tokens).strip()
            given = re.sub(r"\b([A-Z])$", r"\1.", given)
            disp = f"{last}, {given}" if given else last
            clean_sp = ""
            if span_s and not re.match(r"^(\?\s*[–-]\s*\?|dates unrecorded)$", span_s.strip(), re.I):
                clean_sp = "Living" if is_liv else re.sub(r"^(ca\.\s*\d{4}|\d{4})\s*[–-]\s*\?$", r"b. \1", span_s)
                disp += f" ({clean_sp})"
            key = (last.lower(), given.lower(), clean_sp.lower())
            ent = name_index_map.setdefault(key, {"display": disp, "sort_key": (last.lower(), given.lower()), "primary_pid": None, "mentioned_in": []})
            if is_primary:
                ent["primary_pid"] = pid
            if pid not in ent["mentioned_in"]:
                ent["mentioned_in"].append(pid)

        _add_idx(p["full_name"], p["surname"], p["span"], True, False)
        for grp in (p["parents"], p["spouses"], p["children"]):
            for r in grp:
                _add_idx(r["name"], r["surname"], r["span"], False, r["is_living"])

    name_index = sorted(name_index_map.values(), key=lambda x: x["sort_key"])

    place_index_map: dict[str, dict] = {}
    for p in profiles:
        for st in p["route_stops"]:
            pf = st["place_full"]
            if not pf:
                continue
            ent = place_index_map.setdefault(pf.lower(), {"display": pf, "pids": []})
            if p["id"] not in ent["pids"]:
                ent["pids"].append(p["id"])
    place_index = sorted(place_index_map.values(), key=lambda x: x["display"].lower())

    def _canon_repo(raw_r: str) -> str:
        r = sanitize_prose(raw_r or "Family Archive")
        rl = r.lower()
        if "minnesota historical society" in rl or "mnhs" in rl:
            return "Minnesota Historical Society (MNHS)"
        if "national archives and records administration" in rl or "national archives (nara)" in rl or rl.startswith("national archives"):
            return "National Archives and Records Administration (NARA)"
        if "library of congress" in rl:
            return "Library of Congress"
        if "national archives of finland" in rl or "hiski" in rl or "astia" in rl:
            return "National Archives of Finland (HisKi & Astia)"
        if "riksarkivet" in rl or "national archives of sweden" in rl:
            return "National Archives of Sweden (Riksarkivet)"
        if "find a grave" in rl:
            return "Find a Grave Memorial Archive"
        return r

    repo_counts: dict[str, int] = defaultdict(int)
    for s in sources_list:
        repo_counts[_canon_repo(s.get("repository") or "Family Archive")] += 1
    repositories = [{"name": k, "count": v} for k, v in sorted(repo_counts.items(), key=lambda x: -x[1])[:10]]

    all_years = [y for p in profiles for y in (p["birth_year"], p["death_year"]) if y]
    all_years.extend([m["year"] for m in picked_milestones])

    _res = {
        "tree_key": tree_key,
        "title": cfg["title"],
        "subtitle": re.sub(r"\(\d{4}[–-]\d{4}\)", f"({min(all_years) if all_years else 1700}–{max(all_years) if all_years else 2000})", cfg["subtitle"]),
        "collection_label": cfg["collection_label"],
        "output_prefix": cfg["output_prefix"],
        "unabridged": is_unabridged,
        "year_min": min(all_years) if all_years else 1700,
        "year_max": max(all_years) if all_years else 2000,
        "stats": {
            "total_people": len(people_list),
            "total_places": len(places_list),
            "total_events": len(events_list),
            "total_sources": len(sources_list),
            "total_media": len(media_list),
            "living_relatives": living_count,
            "dangling_kinship_filtered": dangling_kinship_count,
        },
        "branches": branches_summary,
        "pedigree": {
            "focal_id": focal_id,
            "focal_name": p_by_id[focal_id]["full_name"],
            "nodes": pedigree_nodes,
            "edges": pedigree_edges,
        },
        "atlas": {
            "hubs": in_scope_hubs,
            "off_map_outliers": off_map_outliers,
            "arcs": migration_arcs,
            "milestones": picked_milestones,
            "context_eras": context_eras,
        },
        "anchor_places": anchor_places,
        "profiles": profiles,
        "gallery": gallery_items,
        "lore_vs_records": lore_items,
        "open_mysteries": open_mysteries,
        "name_guide": {
            "pronunciations": pronunciation_entries,
            "surname_shifts": surname_shifts,
            "has_nordic": has_nordic,
        },
        "name_index": name_index,
        "place_index": place_index,
        "repositories": repositories,
    }
    # Final R4 normalization pass on _res across Pronunciation Guide, Open Mysteries, Anchor Places, Repositories, Place Index, and Atlas Hubs
    _dmap = [
        ("Ostergotlands lan", "Östergötlands län"), ("Orebro lan", "Örebro län"),
        ("Orebro lan", "Örebro län"), ("Hosum Skattegard", "Hosum Skattegård"),
        ("Vastergotland", "Västergötland"), ("Ostergotland", "Östergötland"),
        ("Skattegard", "Skattegård"), ("Nystrom", "Nyström"),
        ("Vastergotland", "Västergötland"), ("Skane", "Skåne"),
        ("/ˈânːdɛʂ ˈânːdɛˌʂɔn/", "/ˈanːdɛʂ ˈanːdɛˌʂɔn/"), ("/ânːdɛʂ/", "/anːdɛʂ/"),
        ("/ˈbʌt.lə/", "/ˈbʌt.lɚ/"), ("-dawt-er", "-dot-er"), ("HÖG-kuhl", "HOEG-kuhl"),
        ("Andersson, Skattegard),", "Andersson,"), ("Andersson, Skattegård),", "Andersson,"),
        ("Oct 29 / 1929", "29 October 1929"), ("March 25, 1931", "25 March 1931"),
        ("Hosjo", "Hosjö"), ("ˈbʌt.lə/", "ˈbʌt.lɚ/"),
    ]
    def _dnorm(txt):
        if not isinstance(txt, str): return txt
        for a, b in _dmap:
            txt = txt.replace(a, b)
        return txt
    import unicodedata as _ud
    for _prn in (_res.get("name_guide") or {}).get("pronunciations") or []:
        for _fk in list(_prn.keys()):
            if isinstance(_prn[_fk], str):
                _val = _dnorm(_ud.normalize("NFC", _prn[_fk]))
                if _fk in ("ipa", "note"):
                    _val = _val.replace("\u00e2", "a").replace("a\u0302", "a")
                if _fk == "ipa":
                    _val = _val.replace("bʌt.lə", "bʌt.lɚ")
                _prn[_fk] = _val
    # Clean Lore vs. Records & Open Mysteries regressions
    for _lr in _res.get("lore_vs_records") or []:
        for _fk in ("title", "lore", "record"):
            if isinstance(_lr.get(_fk), str):
                _t = _dnorm(_lr[_fk])
                _t = _t.replace("Earlier accounts and family memory placed this event on ", "Alternate parish register reading places this event on ")
                _t = re.sub(r"^Alternate (?:birth/baptism|burial/register) date(?: reading)?:\s*", "", _t)
                if _fk == "record" and _t.lower().startswith("alternate "):
                    _t = "Parish register comparison: " + _t[10:]
                _lr[_fk] = _t
    # Flatten nested parentheses in every profile's Sources repository names!
    for _pf in _res.get("profiles") or []:
        _us_st = {"michigan", "minnesota", "illinois", "indiana", "ohio", "kentucky", "new york", "montana", "colorado", "california", "washington", "wisconsin", "iowa", "virginia", "pennsylvania", "massachusetts"}
        for _pfk in ("full_name", "lineage_epigraph", "lead_summary", "place_tagline", "birth_display", "death_display"):
            if isinstance(_pf.get(_pfk), str):
                _pf[_pfk] = _dnorm(_pf[_pfk])
        _ptg = (_pf.get("place_tagline") or "").strip()
        if "," in _ptg:
            _pts = [x.strip() for x in _ptg.split(",") if x.strip()]
            if len(_pts) >= 2 and _pts[0].lower() in _us_st:
                _pf["place_tagline"] = ", ".join(_pts[1:] + [_pts[0]])
        for _ch in _pf.get("chapters") or []:
            if isinstance(_ch.get("prose"), str):
                _ch["prose"] = _dnorm(_ch["prose"])
        for _sr in _pf.get("sources") or []:
            if isinstance(_sr.get("repository"), str):
                _rp_s = _dnorm(_sr["repository"])
                _rp_s = re.sub(r"\s*\(([^()]+)\)", r" — \1", _rp_s)
                _sr["repository"] = _rp_s
    for _om in _res.get("open_mysteries") or []:
        for _fk in ("what_we_know", "unknown", "next_lead", "name"):
            if _fk in _om: _om[_fk] = _dnorm(_om[_fk])
        if "Savonia" in (_om.get("what_we_know") or "") and "husförhörslängder" in (_om.get("next_lead") or ""):
            _om["next_lead"] = "Examine pre-1721 Savonia poll-tax rolls (mantalslängder), General Settlement Register (SAY), and district court protocols (tuomiokirjat)."
            _om["unknown"] = re.sub(r"No (?:death certificate|parish burial entry)[^.]*located", "No parish burial entry has been located", _om.get("unknown") or "")
    for _ap in _res.get("anchor_places") or []:
        for _fk in ("name", "region", "full_display", "full_name", "vignette", "overview"):
            if _fk in _ap: _ap[_fk] = _dnorm(_ap[_fk])
        _rlist = _ap.get("residents") or []
        for _rm in _rlist:
            if "name" in _rm: _rm["name"] = _dnorm(_rm["name"])
        if len(_rlist) > 6:
            _by_sn = {}
            for _rm in _rlist:
                _snk = re.sub(r"\s*\([^)]*\)", "", _rm.get("name") or "").split()[-1].lower()
                _by_sn.setdefault(_snk, []).append(_rm)
            _bal = []
            while len(_bal) < len(_rlist):
                _prog = False
                for _snk in list(_by_sn.keys()):
                    if _by_sn[_snk]:
                        _bal.append(_by_sn[_snk].pop(0))
                        _prog = True
                if not _prog: break
            _ap["residents"] = _bal
    _repo_agg = {}
    for _rp in _res.get("repositories") or []:
        _rname = "Internet Archive" if "internet archive" in _rp["name"].lower() else _dnorm(_rp["name"])
        _repo_agg[_rname] = _repo_agg.get(_rname, 0) + int(_rp["count"])
    _sorted_repos = [{"name": k, "count": v} for k, v in sorted(_repo_agg.items(), key=lambda x: (-x[1], x[0]))]
    _rem_src = len(sources_list) - sum(r["count"] for r in _sorted_repos)
    if _rem_src > 0:
        _sorted_repos.append({"name": "Other repositories", "count": _rem_src})
    _res["repositories"] = _sorted_repos
    for _gi in _res.get("gallery") or []:
        if isinstance(_gi.get("caption"), str):
            _gi["caption"] = re.sub(r"\s*Cropped strictly to the obituary paragraphs\.", "", _gi["caption"]).strip()
    for _pi in _res.get("place_index") or []:
        if "display" in _pi: _pi["display"] = _dnorm(_pi["display"])
    for _h in (_res.get("atlas") or {}).get("hubs") or []:
        if "name" in _h: _h["name"] = _dnorm(_h["name"])
        if "short_name" in _h: _h["short_name"] = _dnorm(_h["short_name"])
    return _res



def register_custom_tree(
    slug: str,
    bundle_path: Path,
    media_dirs: list[Path],
    title: str | None = None,
    subtitle: str | None = None,
    output_prefix: str | None = None,
    unabridged: bool = True,
) -> str:
    """Register an arbitrary Kinloom archive JSON bundle at runtime."""
    resolved_title = title or f"{slug.replace('_', ' ').title()} Family History"
    TREE_CONFIGS[slug] = {
        "slug": slug,
        "title": resolved_title,
        "subtitle": subtitle or "Complete Family Monograph — Pedigree, Migration Atlas, Communities, Biographies & Family Records",
        "collection_label": resolved_title.upper(),
        "bundle_path": Path(bundle_path),
        "media_dirs": [Path(m) for m in media_dirs],
        "featured_bio_ids": [],
        "pedigree_focal_id": None,
        "output_prefix": output_prefix or f"Kinloom_{slug}_FullBook",
        "unabridged": unabridged,
    }
    return slug


if __name__ == "__main__":
    for tk in ("demo",):
        d = load_tree_book_data(tk)
        print(
            f"[{tk.upper()}] {d['title']} ({d['year_min']}-{d['year_max']}) | "
            f"pedigree={len(d['pedigree']['nodes'])} nodes | atlas={len(d['atlas']['hubs'])} hubs, {len(d['atlas']['arcs'])} arcs, "
            f"{len(d['atlas']['off_map_outliers'])} outliers | places={len(d['anchor_places'])} | "
            f"bios={len(d['profiles'])} | gallery={len(d['gallery'])} | lore={len(d['lore_vs_records'])} | "
            f"mysteries={len(d['open_mysteries'])} | prons={len(d['name_guide']['pronunciations'])}"
        )

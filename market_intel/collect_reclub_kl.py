#!/usr/bin/env python3
"""Reusable Greater KL / Klang Valley Reclub Pickleball Meet Collector.

Uses Python 3.12 standard library only (zero third-party dependencies).
Primary extraction uses Nuxt 3 __NUXT_DATA__ (devalue payload) with HTML/text
fallbacks, infers/validates dates in MYT (UTC+8), classifies window buckets,
filters strictly to Greater KL / Klang Valley, normalizes fees/durations/DUPR
tiers, deduplicates by canonical https://reclub.co/m/<CODE> URL, and writes
kl_meets_raw.json + kl_meets_raw.csv.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from datetime import date, datetime, timedelta, timezone
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

# Ensure UTF-8 console output on Windows PowerShell 5.1
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

MYT = timezone(timedelta(hours=8))

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

SKILL_BUCKETS = (
    "Open / All Levels / Unspecified",
    "Beginner (<2.5)",
    "Low Intermediate (2.5–2.99)",
    "Intermediate (3.0–3.49)",
    "Advanced (3.5+)",
)

CSV_FIELDS = [
    "meet_code",
    "url",
    "title",
    "club_name",
    "club_slug",
    "club_url",
    "date_str",
    "date_iso",
    "day_of_week",
    "is_weekend",
    "start_time_str",
    "start_hour_24",
    "is_peak",
    "duration_hours",
    "is_ended",
    "is_cancelled",
    "window_bucket",
    "venue_name",
    "address",
    "postcode",
    "latitude",
    "longitude",
    "area_region",
    "sub_area",
    "fee_myr",
    "fee_raw",
    "rate_per_hour_myr",
    "max_players",
    "num_players",
    "court_count",
    "pax_per_court",
    "pax_per_court_source",
    "is_singles",
    "effective_rate_per_hour_myr",
    "dupr_min",
    "dupr_max",
    "skill_raw",
    "skill_bucket",
    "primary_format",
    "is_dupr_rated",
    "is_king_court",
    "is_social",
    "is_coaching_or_drill",
    "format_tags",
    "source_type",
    "fetched_at",
]

MONTH_MAP = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

WEEKDAY_MAP = {
    "mon": 0, "monday": 0,
    "tue": 1, "tues": 1, "tuesday": 1,
    "wed": 2, "wednesday": 2,
    "thu": 3, "thur": 3, "thurs": 3, "thursday": 3,
    "fri": 4, "friday": 4,
    "sat": 5, "saturday": 5,
    "sun": 6, "sunday": 6,
}

WEEKDAY_NAMES = [
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"
]

# Non-KL / out-of-region exclusion keywords (word-boundary matched).
# Note: "Jalan Ipoh" is in KL City and handled via negative lookbehind.
EXCLUDED_REGIONS = [
    (r"\bpenang\b", "Penang"),
    (r"\bpulau pinang\b", "Penang"),
    (r"\bgeorge\s*town\b", "Penang"),
    (r"\bgeorgetown\b", "Penang"),
    (r"\bbayan lepas\b", "Penang"),
    (r"\bbutterworth\b", "Penang"),
    (r"\bbukit mertajam\b", "Penang"),
    (r"\btanjung tokong\b", "Penang"),
    (r"\bperai\b", "Penang"),
    (r"\bjohor\b", "Johor"),
    (r"\bjohor bahru\b", "Johor Bahru"),
    (r"\bmount austin\b", "Johor Bahru"),
    (r"\bskudai\b", "Johor Bahru"),
    (r"\biskandar puteri\b", "Johor"),
    (r"\bmelaka\b", "Melaka"),
    (r"\bmalacca\b", "Melaka"),
    (r"\bsingapore\b", "Singapore"),
    (r"\bsabah\b", "Sabah"),
    (r"\bkota kinabalu\b", "Sabah"),
    (r"\bsandakan\b", "Sabah"),
    (r"\btawau\b", "Sabah"),
    (r"\bsarawak\b", "Sarawak"),
    (r"\bkuching\b", "Sarawak"),
    (r"\bmiri\b", "Sarawak"),
    (r"\bsibu\b", "Sarawak"),
    (r"\bbintulu\b", "Sarawak"),
    (r"(?<!jalan\s)\bipoh\b", "Ipoh"),
    (r"\bperak\b", "Perak"),
    (r"\btaiping\b", "Perak"),
    (r"\bkuantan\b", "Pahang"),
    (r"\bpahang\b", "Pahang"),
    (r"\bseremban\b", "Negeri Sembilan"),
    (r"\bnegeri sembilan\b", "Negeri Sembilan"),
    (r"\bnilai\b", "Negeri Sembilan"),
    (r"\balor setar\b", "Kedah"),
    (r"\bkedah\b", "Kedah"),
    (r"\bsungai petani\b", "Kedah"),
    (r"\blangkawi\b", "Kedah"),
    (r"\bkota bharu\b", "Kelantan"),
    (r"\bkelantan\b", "Kelantan"),
    (r"\bterengganu\b", "Terengganu"),
    (r"\bperlis\b", "Perlis"),
    (r"\blabuan\b", "Labuan"),
]

# Ordered specific-first for KL City sub-areas
KL_CITY_PATTERNS: list[tuple[str, str]] = [
    (r"\bklcc\b", "KLCC"),
    (r"\bchow kit\b", "Chow Kit"),
    (r"\bmont kiara\b", "Mont Kiara"),
    (r"\bbukit kiara\b|\bklgcc\b", "Bukit Kiara"),
    (r"\bsri hartamas\b|\bhartamas\b", "Hartamas"),
    (r"\bdesa park\s?city\b", "Desa ParkCity"),
    (r"\bbangsar south\b", "Bangsar South"),
    (r"\bbangsar\b", "Bangsar"),
    (r"\bbukit jalil\b", "Bukit Jalil"),
    (r"\bttdi\b|\btaman tun dr ismail\b", "TTDI"),
    (r"\bkepong\b", "Kepong"),
    (r"\bsetapak\b", "Setapak"),
    (r"\bwangsa maju\b", "Wangsa Maju"),
    (r"\bsentul\b", "Sentul"),
    (r"\bsegambut\b", "Segambut"),
    (r"\bsungai besi\b|\bsg besi\b", "Sungai Besi"),
    (r"\bjalan ipoh\b", "Jalan Ipoh"),
    (r"\bkuchai lama\b|\bkuchai\b", "Kuchai Lama"),
    (r"\bold klang road\b|\bjalan klang lama\b", "Old Klang Road"),
    (r"\bmid valley\b", "Mid Valley"),
    (r"\bbukit bintang\b", "Bukit Bintang"),
    (r"\btrx\b|\btun razak exchange\b", "TRX"),
    (r"\bbrickfields\b|\bkl sentral\b", "KL Sentral / Brickfields"),
    (r"\bsri petaling\b", "Sri Petaling"),
    (r"\btitiwangsa\b", "Titiwangsa"),
    (r"\bpudu\b|\bimbi\b|\bchan sow lin\b", "Pudu / Imbi"),
    (r"\bmaluri\b|\bshamelin\b", "Cheras KL"),
    (r"\bcheras\b(?=.*(?:kuala lumpur|\bkl\b|\b56\d{3}\b))", "Cheras KL"),
    (r"\bsetiawangsa\b|\bjelatek\b|\bkeramat\b", "Setiawangsa / Keramat"),
    (r"\bpublika\b|\bdutamas\b|\bsolaris\b", "Dutamas / Solaris"),
    (r"\bdamansara heights\b|\bbukit damansara\b", "Damansara Heights"),
    (r"\bseputeh\b|\bdesa petaling\b|\bsalak south\b|\boug\b", "Seputeh / OUG"),
    (r"\bkuala lumpur\b", "Kuala Lumpur"),
]

# Ordered specific-first for Selangor / Klang Valley sub-areas
SELANGOR_PATTERNS: list[tuple[str, str]] = [
    (r"\bkota damansara\b", "Kota Damansara"),
    (r"\bara damansara\b", "Ara Damansara"),
    (r"\bmutiara damansara\b", "Mutiara Damansara"),
    (r"\bdamansara perdana\b", "Damansara Perdana"),
    (r"\bdamansara utama\b|\buptown\b", "Damansara Utama"),
    (r"\bdamansara jaya\b", "Damansara Jaya"),
    (r"\bbandar utama\b|\b1 utama\b", "Bandar Utama"),
    (r"\bkelana jaya\b", "Kelana Jaya"),
    (r"\btropicana\b", "Tropicana"),
    (r"\bpetaling jaya\b|\bpj\b|\bss\s?2\b|\bsection\s?13\b|\bsection\s?19\b", "Petaling Jaya"),
    (r"\bdamansara\b", "Damansara"),
    (r"\busj\b", "USJ"),
    (r"\bsubang jaya\b|\bsubang\b", "Subang Jaya"),
    (r"\bbandar sunway\b|\bsunway\b", "Sunway"),
    (r"\bpuchong\b", "Puchong"),
    (r"\bsetia alam\b", "Setia Alam"),
    (r"\bbukit jelutong\b|\bglenmarie\b|\bkota kemuning\b", "Shah Alam"),
    (r"\bshah alam\b", "Shah Alam"),
    (r"\bcyberjaya\b", "Cyberjaya"),
    (r"\bputrajaya\b", "Putrajaya"),
    (r"\bkajang\b", "Kajang"),
    (r"\bbangi\b", "Bangi"),
    (r"\bseri kembangan\b|\bbalakong\b|\bserdang\b", "Seri Kembangan"),
    (r"\bampang\b|\bpandan indah\b|\bpandan jaya\b", "Ampang Selangor"),
    (r"\bklang\b|\bport klang\b", "Klang"),
    (r"\brawang\b", "Rawang"),
    (r"\bselayang\b", "Selayang"),
    (r"\bbatu caves\b|\bgombak\b", "Batu Caves / Gombak"),
    (r"\bsungai buloh\b|\bsg buloh\b", "Sungai Buloh"),
    (r"\bcheras\b", "Cheras Selangor"),
    (r"\bselangor\b", "Selangor"),
]

DEVALUE_WRAPPERS = frozenset(
    {"ShallowReactive", "Reactive", "Ref", "ShallowRef", "EmptyRef", "Set", "Date"}
)


class ReclubHTMLInspector(HTMLParser):
    """Lightweight stdlib HTML parser collecting text blocks, links, meta tags, and Nuxt/LD scripts."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title: str = ""
        self.meta: dict[str, str] = {}
        self.links: list[str] = []
        self.text_chunks: list[str] = []
        self.nuxt_data_raw: str | None = None
        self.ld_json_raw: list[str] = []
        self.headings: list[str] = []

        self._in_title = False
        self._in_heading = False
        self._skip_depth = 0
        self._capture_script_kind: str | None = None
        self._script_buf: list[str] = []
        self._heading_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        tag_l = tag.lower()

        if tag_l == "a" and "href" in attr_map:
            self.links.append(attr_map["href"])

        if tag_l == "meta":
            key = (attr_map.get("property") or attr_map.get("name") or "").lower()
            content = attr_map.get("content", "")
            if key and content:
                self.meta[key] = content

        if tag_l == "title":
            self._in_title = True

        if tag_l in ("h1", "h2", "h3"):
            self._in_heading = True
            self._heading_buf = []

        if tag_l == "script":
            script_id = attr_map.get("id", "")
            script_type = attr_map.get("type", "").lower()
            if script_id == "__NUXT_DATA__":
                self._capture_script_kind = "nuxt_data"
                self._script_buf = []
            elif "ld+json" in script_type:
                self._capture_script_kind = "ld_json"
                self._script_buf = []
            else:
                self._skip_depth += 1
            return

        if tag_l in ("style", "noscript", "svg"):
            self._skip_depth += 1

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l == "title":
            self._in_title = False
        if tag_l in ("h1", "h2", "h3") and self._in_heading:
            self._in_heading = False
            heading_text = " ".join(" ".join(self._heading_buf).split())
            if heading_text:
                self.headings.append(heading_text)
        if tag_l == "script":
            if self._capture_script_kind == "nuxt_data":
                self.nuxt_data_raw = "".join(self._script_buf)
                self._capture_script_kind = None
                self._script_buf = []
            elif self._capture_script_kind == "ld_json":
                self.ld_json_raw.append("".join(self._script_buf))
                self._capture_script_kind = None
                self._script_buf = []
            elif self._skip_depth > 0:
                self._skip_depth -= 1
            return

        if tag_l in ("style", "noscript", "svg") and self._skip_depth > 0:
            self._skip_depth -= 1

        if tag_l in ("p", "div", "li", "br", "tr", "section", "article", "h1", "h2", "h3", "h4"):
            self.text_chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._capture_script_kind is not None:
            self._script_buf.append(data)
            return
        if self._skip_depth > 0:
            return
        cleaned = html.unescape(data)
        if self._in_title:
            self.title += cleaned
        if self._in_heading:
            self._heading_buf.append(cleaned)
        stripped = cleaned.strip()
        if stripped:
            self.text_chunks.append(stripped + " ")

    def get_clean_text(self) -> str:
        raw = "".join(self.text_chunks)
        lines = [" ".join(line.split()) for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


class PoliteFetcher:
    """Thread-safe HTTP fetcher with per-request polite delay and transient retries."""

    def __init__(self, delay_sec: float = 0.3, timeout_sec: float = 20.0, retries: int = 2) -> None:
        self.delay_sec = delay_sec
        self.timeout_sec = timeout_sec
        self.retries = retries

    def fetch(self, url: str) -> tuple[str | None, int | None, str | None]:
        """Return (html_text, status_code, error_message)."""
        last_err: str | None = None
        last_status: int | None = None

        for attempt in range(self.retries + 1):
            if self.delay_sec > 0:
                time.sleep(self.delay_sec * (attempt + 1))

            req = Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                },
            )
            try:
                with urlopen(req, timeout=self.timeout_sec) as resp:
                    status = getattr(resp, "status", 200)
                    charset = resp.headers.get_content_charset() or "utf-8"
                    raw_bytes = resp.read()
                    text = raw_bytes.decode(charset, errors="replace")
                    return text, status, None
            except HTTPError as exc:
                last_status = exc.code
                last_err = f"HTTP {exc.code}: {exc.reason}"
                if exc.code in (429, 500, 502, 503, 504) and attempt < self.retries:
                    time.sleep(0.8 * (attempt + 1))
                    continue
                return None, last_status, last_err
            except URLError as exc:
                last_err = f"URL error: {exc.reason}"
                if attempt < self.retries:
                    continue
                return None, None, last_err
            except Exception as exc:  # noqa: BLE001
                last_err = f"Fetch error: {exc}"
                if attempt < self.retries:
                    continue
                return None, None, last_err

        return None, last_status, last_err


def decode_nuxt_payload(raw_json: str) -> dict[str, Any] | None:
    """Hydrate Nuxt 3 __NUXT_DATA__ devalue flat index array safely."""
    if not raw_json:
        return None
    try:
        arr = json.loads(raw_json)
    except json.JSONDecodeError:
        return None
    if not isinstance(arr, list) or len(arr) < 2:
        return None

    memo: dict[int, Any] = {}

    def _deref(idx: int) -> Any:
        if not isinstance(idx, int) or idx < 0 or idx >= len(arr):
            return idx
        if idx in memo:
            return memo[idx]
        val = arr[idx]
        if isinstance(val, list):
            if len(val) >= 1 and isinstance(val[0], str) and val[0] in DEVALUE_WRAPPERS:
                tag = val[0]
                if tag == "EmptyRef":
                    res: Any = None
                elif tag == "Set":
                    res = [_deref(x) if isinstance(x, int) else x for x in val[1:]]
                elif tag == "Date" and len(val) >= 2:
                    res = val[1]
                elif len(val) >= 2 and isinstance(val[1], int):
                    res = _deref(val[1])
                else:
                    res = val[1] if len(val) >= 2 else None
                memo[idx] = res
                return res
            res_list: list[Any] = []
            memo[idx] = res_list
            for x in val:
                res_list.append(_deref(x) if isinstance(x, int) else x)
            return res_list
        if isinstance(val, dict):
            res_dict: dict[str, Any] = {}
            memo[idx] = res_dict
            for k, v in val.items():
                res_dict[k] = _deref(v) if isinstance(v, int) else v
            return res_dict
        return val

    root_idx = 1
    if isinstance(arr[0], list) and len(arr[0]) >= 2 and isinstance(arr[0][1], int):
        root_idx = arr[0][1]
    root = _deref(root_idx)
    return root if isinstance(root, dict) else None


def normalize_meet_url(url: str) -> tuple[str, str] | None:
    """Normalize any /m/<CODE> URL to ('https://reclub.co/m/<CODE>', '<CODE>')."""
    if not url:
        return None
    m = re.search(
        r"(?:https?://(?:www\.)?reclub\.co)?/m/([A-Za-z0-9_-]{4,16})(?:[/?#]|$)",
        url.strip(),
    )
    if not m:
        return None
    code = m.group(1).upper()
    if code in {"CREATE", "NEW", "EDIT", "LOGIN", "SIGNUP", "SEARCH"}:
        return None
    return f"https://reclub.co/m/{code}", code


def normalize_club_url(url: str) -> str | None:
    """Normalize a /clubs/@<slug> or /clubs/<slug> URL."""
    if not url:
        return None
    m = re.search(
        r"(?:https?://(?:www\.)?reclub\.co)?(/clubs/[@A-Za-z0-9_.-]+)(?:[/?#]|$)",
        url.strip(),
    )
    if not m:
        return None
    path = m.group(1)
    if path.lower().rstrip("/") == "/clubs":
        return None
    return f"https://reclub.co{path}"


def harvest_reclub_links(
    html_text: str,
    base_url: str = "https://reclub.co",
) -> tuple[set[str], set[str]]:
    """Extract normalized meet URLs and club URLs from HTML and __NUXT_DATA__."""
    meets: set[str] = set()
    clubs: set[str] = set()

    for m in re.finditer(r"(?:https?://(?:www\.)?reclub\.co)?/m/([A-Za-z0-9_-]{4,16})", html_text):
        norm = normalize_meet_url(m.group(0))
        if norm:
            meets.add(norm[0])

    for m in re.finditer(r"(?:https?://(?:www\.)?reclub\.co)?(/clubs/[@A-Za-z0-9_.-]+)", html_text):
        c_norm = normalize_club_url(m.group(0))
        if c_norm:
            clubs.add(urljoin(base_url, c_norm))

    nuxt_m = re.search(
        r'<script[^>]+id=["\']__NUXT_DATA__["\'][^>]*>(.*?)</script>',
        html_text,
        re.IGNORECASE | re.DOTALL,
    )
    if nuxt_m:
        root = decode_nuxt_payload(nuxt_m.group(1))
        if root and isinstance(root.get("data"), dict):
            for val in root["data"].values():
                if not isinstance(val, dict):
                    continue
                for list_key in ("activities", "meets", "upcomingMeets", "pastMeets"):
                    items = val.get(list_key)
                    if isinstance(items, list):
                        for item in items:
                            if isinstance(item, dict):
                                rc = item.get("referenceCode")
                                if isinstance(rc, str) and rc.strip():
                                    norm = normalize_meet_url(f"/m/{rc.strip()}")
                                    if norm:
                                        meets.add(norm[0])
                for club_key in ("clubs", "groups"):
                    c_items = val.get(club_key)
                    if isinstance(c_items, list):
                        for ci in c_items:
                            if isinstance(ci, dict) and isinstance(ci.get("slug"), str):
                                slug = ci["slug"].lstrip("@")
                                if slug:
                                    clubs.add(f"https://reclub.co/clubs/@{slug}")

    return meets, clubs


def infer_meet_date(
    date_text: str,
    ref_date: date,
    is_ended: bool,
) -> tuple[str | None, str | None]:
    """Infer YYYY-MM-DD and weekday name from Reclub date header text."""
    if not date_text:
        return None, None

    text = " ".join(date_text.split())

    iso_m = re.search(r"\b(20\d{2})-(\d{2})-(\d{2})\b", text)
    if iso_m:
        try:
            dt = date(int(iso_m.group(1)), int(iso_m.group(2)), int(iso_m.group(3)))
            return dt.isoformat(), WEEKDAY_NAMES[dt.weekday()]
        except ValueError:
            pass

    wd_num: int | None = None
    wd_m = re.search(
        r"\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)\b",
        text,
        re.IGNORECASE,
    )
    if wd_m:
        wd_num = WEEKDAY_MAP.get(wd_m.group(1).lower())

    month_pat = (
        r"(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
        r"Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
    )
    md_match = re.search(
        rf"\b{month_pat}\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s*(20\d{{2}}))?\b",
        text,
        re.IGNORECASE,
    )
    dm_match = None if md_match else re.search(
        rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+{month_pat}(?:,?\s*(20\d{{2}}))?\b",
        text,
        re.IGNORECASE,
    )

    month_num: int | None = None
    day_num: int | None = None
    explicit_year: int | None = None

    if md_match:
        month_num = MONTH_MAP.get(md_match.group(1).lower())
        day_num = int(md_match.group(2))
        if md_match.group(3):
            explicit_year = int(md_match.group(3))
    elif dm_match:
        day_num = int(dm_match.group(1))
        month_num = MONTH_MAP.get(dm_match.group(2).lower())
        if dm_match.group(3):
            explicit_year = int(dm_match.group(3))

    if month_num is None or day_num is None:
        return None, None

    if explicit_year is not None:
        try:
            dt = date(explicit_year, month_num, day_num)
            return dt.isoformat(), WEEKDAY_NAMES[dt.weekday()]
        except ValueError:
            return None, None

    candidates: list[date] = []
    for y in (ref_date.year - 1, ref_date.year, ref_date.year + 1):
        try:
            candidates.append(date(y, month_num, day_num))
        except ValueError:
            continue

    if not candidates:
        return None, None

    if wd_num is not None:
        wd_matches = [c for c in candidates if c.weekday() == wd_num]
        if wd_matches:
            candidates = wd_matches

    if len(candidates) == 1:
        chosen = candidates[0]
        return chosen.isoformat(), WEEKDAY_NAMES[chosen.weekday()]

    if is_ended:
        past = [c for c in candidates if c <= ref_date]
        chosen = max(past) if past else min(candidates, key=lambda c: abs((c - ref_date).days))
    else:
        upcoming = [c for c in candidates if c >= ref_date - timedelta(days=3)]
        chosen = (
            min(upcoming, key=lambda c: abs((c - ref_date).days))
            if upcoming
            else min(candidates, key=lambda c: abs((c - ref_date).days))
        )

    return chosen.isoformat(), WEEKDAY_NAMES[chosen.weekday()]


def classify_window_bucket(
    date_iso: str | None,
    is_ended: bool,
    start_date: date,
    days: int,
) -> str:
    """Classify meet into target_4day, benchmark_upcoming, benchmark_recent, or undated."""
    if not date_iso:
        return "undated"
    try:
        meet_dt = date.fromisoformat(date_iso)
    except ValueError:
        return "undated"

    end_date = start_date + timedelta(days=days - 1)
    if is_ended or meet_dt < start_date:
        return "benchmark_recent"
    if start_date <= meet_dt <= end_date:
        return "target_4day"
    return "benchmark_upcoming"


def _time_str_to_minutes(t_str: str) -> int | None:
    m = re.match(r"^\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*$", t_str, re.IGNORECASE)
    if not m:
        return None
    hour = int(m.group(1))
    minute = int(m.group(2) or 0)
    ampm = m.group(3).upper()
    if hour == 12:
        hour = 0
    if ampm == "PM":
        hour += 12
    return hour * 60 + minute


def parse_start_time_and_duration(
    header_text: str,
    full_text: str,
    title: str,
) -> tuple[str | None, float | None, float | None]:
    """Fallback text extractor for (start_time_str, start_hour_24, duration_hours)."""
    start_time_str: str | None = None
    start_hour_24: float | None = None
    duration_hours: float | None = None

    time_range_m = re.search(
        r"(\d{1,2}(?::\d{2})?\s*(?:AM|PM))\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:AM|PM))",
        header_text,
        re.IGNORECASE,
    )
    if time_range_m:
        start_time_str = " ".join(time_range_m.group(1).upper().split())
        end_time_str = " ".join(time_range_m.group(2).upper().split())
        s_mins = _time_str_to_minutes(start_time_str)
        e_mins = _time_str_to_minutes(end_time_str)
        if s_mins is not None:
            start_hour_24 = round(s_mins / 60.0, 2)
        if s_mins is not None and e_mins is not None:
            diff = e_mins - s_mins
            if diff <= 0:
                diff += 24 * 60
            if 30 <= diff <= 12 * 60:
                duration_hours = round(diff / 60.0, 2)
    else:
        at_time_m = re.search(r"(?:@|at)\s*(\d{1,2}:\d{2}\s*(?:AM|PM))", header_text, re.IGNORECASE)
        if not at_time_m:
            at_time_m = re.search(r"\b(\d{1,2}:\d{2}\s*(?:AM|PM))\b", header_text, re.IGNORECASE)
        if at_time_m:
            start_time_str = " ".join(at_time_m.group(1).upper().split())
            s_mins = _time_str_to_minutes(start_time_str)
            if s_mins is not None:
                start_hour_24 = round(s_mins / 60.0, 2)

    for source in (header_text, full_text):
        dur_m = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b", source, re.IGNORECASE)
        if dur_m:
            val = float(dur_m.group(1))
            if 0.5 <= val <= 12.0:
                duration_hours = round(val, 2)
                break
        min_m = re.search(r"\b(\d{2,3})\s*(?:minutes?|mins?)\b", source, re.IGNORECASE)
        if min_m:
            val = int(min_m.group(1)) / 60.0
            if 0.5 <= val <= 12.0:
                duration_hours = round(val, 2)
                break

    if duration_hours is None and title:
        title_dur_m = re.search(
            r"[\[\(]?\b(\d+(?:\.\d+)?)\s*(?:hrs?|hours?|h)\b[\]\)]?",
            title,
            re.IGNORECASE,
        )
        if title_dur_m:
            val = float(title_dur_m.group(1))
            if 0.5 <= val <= 12.0:
                duration_hours = round(val, 2)

    return start_time_str, start_hour_24, duration_hours


def _match_sub_area(text: str, patterns: list[tuple[str, str]]) -> str | None:
    for pat, label in patterns:
        if re.search(pat, text, re.IGNORECASE):
            return label
    return None


def classify_geography(
    venue_name: str,
    address: str,
    club_name: str,
    full_text: str,
    country: str = "",
) -> tuple[bool, str | None, str | None, str | None, str | None]:
    """Classify location into Greater KL / Klang Valley or exclude non-KL meets."""
    if country and country.upper() not in ("MY", "MYS", "MALAYSIA"):
        return False, None, None, None, f"excluded_country:{country}"

    venue_addr_text = " | ".join(part for part in (address, venue_name) if part)
    loc_text = " | ".join(part for part in (address, venue_name, club_name) if part)
    combined_for_exclusion = f"{loc_text}\n{full_text[:1500]}"

    postcode: str | None = None
    pc_m = re.search(r"\b(\d{5})\b", venue_addr_text or loc_text)
    if pc_m:
        postcode = pc_m.group(1)

    # Check excluded regions in venue/address BEFORE generic keyword matching
    for pat, label in EXCLUDED_REGIONS:
        if re.search(pat, venue_addr_text or loc_text, re.IGNORECASE):
            return False, None, None, postcode, f"excluded_region:{label}"

    # 1. Explicit KL / Selangor postcode check
    if postcode:
        pc_num = int(postcode)
        if 50000 <= pc_num <= 60999:
            sub = _match_sub_area(venue_addr_text or loc_text, KL_CITY_PATTERNS) or "Kuala Lumpur"
            return True, "KL City", sub, postcode, None
        if (40000 <= pc_num <= 48999) or (62000 <= pc_num <= 63999) or (68000 <= pc_num <= 68999):
            sub = _match_sub_area(venue_addr_text or loc_text, SELANGOR_PATTERNS) or "Selangor / Klang Valley"
            return True, "Selangor / Klang Valley", sub, postcode, None
        # Non-KL Malaysian postcode (e.g., 10xxx Penang, 80xxx Johor, 30xxx Perak, 75xxx Melaka)
        return False, None, None, postcode, f"excluded_postcode:{postcode}"

    # 2. Match specific KL City sub-areas on venue + address FIRST (ignoring club_name noise)
    if venue_addr_text:
        kl_specific = _match_sub_area(venue_addr_text, KL_CITY_PATTERNS[:-1])
        if kl_specific:
            return True, "KL City", kl_specific, postcode, None

        has_selangor_kw = bool(re.search(r"\bselangor\b", venue_addr_text, re.IGNORECASE))
        has_kl_kw = bool(re.search(r"\b(?:kuala lumpur|wilayah persekutuan)\b", venue_addr_text, re.IGNORECASE))

        # If address says Selangor (or does not claim KL), match specific Selangor sub-areas
        # before generic Kuala Lumpur checks (fixes e.g. Petaling Jaya, Selangor with "[Kuala Lumpur]" club name)
        if has_selangor_kw or not has_kl_kw:
            sel_specific = _match_sub_area(venue_addr_text, SELANGOR_PATTERNS[:-1])
            if sel_specific:
                return True, "Selangor / Klang Valley", sel_specific, postcode, None

        if has_kl_kw and not has_selangor_kw:
            return True, "KL City", "Kuala Lumpur", postcode, None

        sel_any = _match_sub_area(venue_addr_text, SELANGOR_PATTERNS)
        if sel_any:
            return True, "Selangor / Klang Valley", sel_any, postcode, None

    # 3. Fallback to club_name + full_text if venue/address were uninformative
    for pat, label in EXCLUDED_REGIONS:
        if re.search(pat, combined_for_exclusion, re.IGNORECASE):
            return False, None, None, postcode, f"excluded_region:{label}"

    kl_sub_broad = _match_sub_area(f"{club_name}\n{full_text[:2000]}", KL_CITY_PATTERNS)
    if kl_sub_broad:
        return True, "KL City", kl_sub_broad, postcode, None

    sel_sub_broad = _match_sub_area(f"{club_name}\n{full_text[:2000]}", SELANGOR_PATTERNS)
    if sel_sub_broad:
        return True, "Selangor / Klang Valley", sel_sub_broad, postcode, None

    if re.search(r"\b(?:KL|Klang Valley)\b", combined_for_exclusion):
        return True, "KL City", "Kuala Lumpur", postcode, None

    return False, None, None, postcode, "unknown_or_non_kl_region"


def parse_fee(
    full_text: str,
    ignore_amount: float | None = None,
) -> tuple[float | None, str | None]:
    """Extract per-player fee_myr and fee_raw from text."""
    per_player_m = re.search(
        r"Per\s+Player\s*[:\-]?\s*(?:MYR|RM)\s*(\d+(?:\.\d{1,2})?)",
        full_text,
        re.IGNORECASE,
    )
    if per_player_m:
        val = round(float(per_player_m.group(1)), 2)
        return val, per_player_m.group(0).strip()

    # Line-anchored fee cues in notes (e.g. "Fee: RM28", "RM 25 / pax", "RM30 per player")
    fee_line_m = re.search(
        r"(?:Fee|Price|Cost|Payment|Rate|Charge)\s*[:\-]?\s*(?:MYR|RM)\s*(\d+(?:\.\d{1,2})?)"
        r"|(?:MYR|RM)\s*(\d+(?:\.\d{1,2})?)\s*(?:/|\bper\b)\s*(?:player|pax|person|session)",
        full_text,
        re.IGNORECASE,
    )
    if fee_line_m:
        num_str = fee_line_m.group(1) or fee_line_m.group(2)
        val = round(float(num_str), 2)
        if ignore_amount is None or abs(val - ignore_amount) > 0.01:
            if 1.0 <= val <= 150.0:
                return val, fee_line_m.group(0).strip()

    if re.search(
        r"\b(?:Per\s+Player\s*[:\-]?\s*Free|Free\s+(?:session|play|meet|game|entry|to\s+play))\b",
        full_text,
        re.IGNORECASE,
    ):
        return 0.0, "Free"

    candidates: list[tuple[float, str]] = []
    for m in re.finditer(r"\b(MYR|RM)\s*(\d+(?:\.\d{1,2})?)\b", full_text, re.IGNORECASE):
        val = round(float(m.group(2)), 2)
        if ignore_amount is not None and abs(val - ignore_amount) <= 0.01:
            continue
        if 5.0 <= val <= 150.0:
            candidates.append((val, m.group(0).strip()))

    if candidates:
        return candidates[0]

    return None, None


def _map_skill_bucket(
    dupr_min: float | None,
    dupr_max: float | None,
    skill_raw: str,
    title: str,
) -> str:
    if dupr_min is not None:
        if dupr_max is not None and dupr_min <= 2.2 and dupr_max >= 3.5:
            return "Open / All Levels / Unspecified"
        if dupr_min >= 3.5:
            return "Advanced (3.5+)"
        if dupr_min >= 3.0:
            return "Intermediate (3.0–3.49)"
        if dupr_min >= 2.5:
            return "Low Intermediate (2.5–2.99)"
        if dupr_max is not None and dupr_max >= 2.5 and dupr_min >= 2.2:
            return "Low Intermediate (2.5–2.99)"
        return "Beginner (<2.5)"

    if dupr_max is not None:
        if dupr_max <= 2.5:
            return "Beginner (<2.5)"
        if dupr_max < 3.0:
            return "Low Intermediate (2.5–2.99)"
        if dupr_max < 3.5:
            return "Intermediate (3.0–3.49)"
        return "Open / All Levels / Unspecified"

    label_text = f"{skill_raw} {title}".lower()
    if re.search(r"\b(?:all\s*levels?|open\s*(?:play|session|game|to\s*all)|everyone)\b", label_text):
        return "Open / All Levels / Unspecified"
    if re.search(r"\b(?:low[\s\-]*intermediate|high[\s\-]*beginner|upper[\s\-]*beginner|novice\+)\b", label_text):
        return "Low Intermediate (2.5–2.99)"
    if re.search(r"\b(?:advanced|upper[\s\-]*intermediate|high[\s\-]*intermediate)\b", label_text):
        return "Advanced (3.5+)"
    if re.search(r"\bintermediate\b", label_text):
        return "Intermediate (3.0–3.49)"
    if re.search(r"\b(?:beginner|newbie|first[\s\-]*timer|novice|intro)\b", label_text):
        return "Beginner (<2.5)"
    return "Open / All Levels / Unspecified"


def parse_dupr_and_skill(
    skill_text: str,
    title: str,
    full_text: str,
    struct_min: float | None = None,
    struct_max: float | None = None,
) -> tuple[float | None, float | None, str, str]:
    """Extract (dupr_min, dupr_max, skill_raw, skill_bucket)."""
    combined_header = " | ".join(p for p in (skill_text, title) if p)
    search_space = f"{combined_header}\n{full_text[:1800]}"

    text_min: float | None = None
    text_max: float | None = None
    text_skill_raw = skill_text.strip() if skill_text else ""

    def _clean_for_dupr(txt: str) -> str:
        txt = re.sub(r"\b(?:MYR|RM)\s*\d+(?:\.\d+)?\b", " ", txt, flags=re.IGNORECASE)
        txt = re.sub(
            r"\b\d+(?:\.\d+)?\s*(?:hrs?|hours?|mins?|minutes?|h|km|m|pts?|points?)\b",
            " ",
            txt,
            flags=re.IGNORECASE,
        )
        txt = re.sub(r"\b\d{1,2}:\d{2}\b", " ", txt)
        return txt

    for space in (_clean_for_dupr(combined_header), _clean_for_dupr(search_space)):
        range_m = re.search(
            r"(?:DUPR\s*[:\-]?\s*)?\b([1-5]\.\d{1,2})\s*(?:-|–|~|to)\s*([1-5]\.\d{1,2})\b",
            space,
            re.IGNORECASE,
        )
        if range_m:
            v1, v2 = float(range_m.group(1)), float(range_m.group(2))
            if 1.0 <= v1 <= v2 <= 6.5:
                text_min, text_max = v1, v2
                if not text_skill_raw:
                    text_skill_raw = range_m.group(0).strip()
                break

        plus_m = re.search(r"(?:DUPR\s*[:\-]?\s*)?\b([1-5]\.\d{1,2})\s*\+", space, re.IGNORECASE)
        if plus_m:
            v = float(plus_m.group(1))
            if 1.5 <= v <= 6.0:
                text_min = v
                if not text_skill_raw:
                    text_skill_raw = plus_m.group(0).strip()
                break

        min_m = re.search(
            r"(?:DUPR\s*(?:min|>=|>|above)?\s*[:\-]?\s*)\b([1-5]\.\d{1,2})\b",
            space,
            re.IGNORECASE,
        )
        if min_m:
            v = float(min_m.group(1))
            if 1.5 <= v <= 6.0:
                text_min = v
                if not text_skill_raw:
                    text_skill_raw = min_m.group(0).strip()
                break

        cap_m = re.search(
            r"(?:<|<=|below|under|max)\s*(?:DUPR\s*)?([1-5]\.\d{1,2})\b",
            space,
            re.IGNORECASE,
        )
        if cap_m:
            v = float(cap_m.group(1))
            if 1.5 <= v <= 6.0:
                text_max = v
                if not text_skill_raw:
                    text_skill_raw = cap_m.group(0).strip()
                break

    # Reconcile structured Reclub level gate with explicit title/notes DUPR
    dupr_min = struct_min
    dupr_max = struct_max
    if text_min is not None:
        if dupr_min is None or (text_min >= dupr_min and abs(text_min - dupr_min) <= 0.45):
            dupr_min = text_min
    if dupr_max is None and text_max is not None:
        dupr_max = text_max

    raw_parts: list[str] = []
    if text_skill_raw:
        raw_parts.append(text_skill_raw)
    if struct_min is not None or struct_max is not None:
        if struct_min is not None and struct_max is not None:
            gate_str = f"Reclub {struct_min:g}–{struct_max:g}"
        elif struct_min is not None:
            gate_str = f"Reclub {struct_min:g}+"
        else:
            gate_str = f"Reclub <={struct_max:g}"
        if gate_str not in raw_parts:
            raw_parts.append(gate_str)

    bucket = _map_skill_bucket(dupr_min, dupr_max, text_skill_raw, title)
    skill_raw = " | ".join(raw_parts) if raw_parts else bucket
    return dupr_min, dupr_max, skill_raw, bucket


def extract_format_tags(title: str, full_text: str) -> tuple[bool, bool, bool, list[str]]:
    """Detect format flags: (is_dupr_rated, is_king_court, is_social, tags)."""
    combined = f"{title}\n{full_text[:2000]}"
    is_dupr = bool(re.search(r"\bdupr\b", combined, re.IGNORECASE))
    is_king = bool(re.search(r"\b(?:king(?:\s+of\s+the)?\s+court|koc|king\s+court)\b", combined, re.IGNORECASE))
    is_social = bool(re.search(r"\b(?:social|open\s+play|casual|friendly)\b", combined, re.IGNORECASE))

    tags: list[str] = []
    if is_social:
        tags.append("Social")
    if is_king:
        tags.append("King Court")
    if is_dupr:
        tags.append("DUPR")
    if re.search(r"\bladder\b", combined, re.IGNORECASE):
        tags.append("Ladder")
    if re.search(r"\b(?:drill|coaching|clinic)\b", combined, re.IGNORECASE):
        tags.append("Coaching/Drill")
    if re.search(r"\b(?:tournament|league|challenge)\b", combined, re.IGNORECASE):
        tags.append("Competitive/Challenge")
    return is_dupr, is_king, is_social, tags


def _parse_bool(val: Any) -> bool:
    """Handle bool or string 'true'/'false' from Nuxt devalue payloads."""
    if isinstance(val, str):
        return val.strip().lower() == "true"
    return bool(val)


def _parse_meet_from_nuxt(
    root: dict[str, Any],
    canonical_url: str,
    meet_code: str,
    source_type: str,
    ref_date: date,
    days: int,
) -> tuple[dict[str, Any] | None, str | None] | None:
    """Extract structured meet record directly from Nuxt 3 __NUXT_DATA__ payload."""
    data = root.get("data")
    if not isinstance(data, dict):
        return None

    meet_entry: dict[str, Any] | None = None
    for k, v in data.items():
        if k.startswith("meet-") and isinstance(v, dict) and isinstance(v.get("meet"), dict):
            meet_entry = v
            break
    if meet_entry is None:
        return None

    meet = meet_entry["meet"]
    group = meet_entry.get("group") if isinstance(meet_entry.get("group"), dict) else {}

    # Filter out non-pickleball meets (sportId 36 == pickleball)
    sport_obj = meet.get("sport") if isinstance(meet.get("sport"), dict) else {}
    sport_key = sport_obj.get("key")
    sport_id = meet.get("sportId")
    if (sport_key and sport_key != "pickleball") or (sport_id is not None and sport_id != 36):
        return None, f"non_pickleball_sport:{sport_key or sport_id}"

    is_cancelled = _parse_bool(meet.get("isCancelled"))

    title = " ".join(str(meet.get("name") or "").split())
    notes = str(meet.get("notes") or "")
    if not title:
        return None, "missing_title"

    club_name = " ".join(str(group.get("name") or "").split())
    slug = str(group.get("slug") or "").lstrip("@").lower()
    club_url = f"https://reclub.co/clubs/@{slug}" if slug else ""

    # Timestamp & duration in MYT (UTC+8)
    start_ts = meet.get("startDatetime")
    date_iso: str | None = None
    day_of_week: str | None = None
    is_weekend: bool | None = None
    start_time_str: str | None = None
    start_hour_24: float | None = None
    date_str = ""

    if isinstance(start_ts, (int, float)) and start_ts > 0:
        dt_myt = datetime.fromtimestamp(float(start_ts), tz=MYT)
        date_iso = dt_myt.date().isoformat()
        day_of_week = WEEKDAY_NAMES[dt_myt.weekday()]
        is_weekend = dt_myt.weekday() >= 5
        start_time_str = dt_myt.strftime("%I:%M %p").lstrip("0")
        start_hour_24 = round(dt_myt.hour + dt_myt.minute / 60.0, 2)
        date_str = f"{day_of_week}, {dt_myt.strftime('%b')} {dt_myt.day} @ {start_time_str}"

    duration_hours: float | None = None
    dur_sec = meet.get("duration")
    if isinstance(dur_sec, (int, float)) and dur_sec > 0:
        duration_hours = round(float(dur_sec) / 3600.0, 2)
    elif isinstance(start_ts, (int, float)) and isinstance(meet.get("endDatetime"), (int, float)):
        diff_sec = float(meet["endDatetime"]) - float(start_ts)
        if diff_sec > 0:
            duration_hours = round(diff_sec / 3600.0, 2)
    if duration_hours is None:
        _, _, duration_hours = parse_start_time_and_duration(notes[:600], notes, title)

    is_ended = _parse_bool(meet.get("isPast"))

    is_peak: bool | None = None
    if is_weekend is not None:
        is_peak = bool(is_weekend or (start_hour_24 is not None and start_hour_24 >= 18.0))

    # Venue & geography
    venue_obj = meet.get("venue") if isinstance(meet.get("venue"), dict) else {}
    venue_name = " ".join(str(venue_obj.get("name") or "").split())
    loc_obj = venue_obj.get("location") if isinstance(venue_obj.get("location"), dict) else {}
    address = " ".join(str(loc_obj.get("address") or "").split())
    locality = " ".join(str(loc_obj.get("locality") or "").split())
    country = " ".join(str(loc_obj.get("country") or "").split())

    raw_lat = loc_obj.get("latitude")
    raw_lng = loc_obj.get("longitude")
    latitude: float | None = None
    longitude: float | None = None
    try:
        if raw_lat is not None and raw_lng is not None:
            f_lat = float(raw_lat)
            f_lng = float(raw_lng)
            if 1.0 <= f_lat <= 7.5 and 99.0 <= f_lng <= 120.0:
                latitude = round(f_lat, 6)
                longitude = round(f_lng, 6)
    except (TypeError, ValueError):
        pass

    num_players: int | None = None
    raw_np = meet.get("numPlayers")
    if isinstance(raw_np, (int, float)) and not isinstance(raw_np, bool) and raw_np >= 0:
        num_players = int(raw_np)
    elif isinstance(meet.get("players"), list):
        num_players = len(meet["players"])

    max_players: int | None = None
    for mp_key in ("maxPlayers", "playerLimit", "spots"):
        raw_mp = meet.get(mp_key)
        if isinstance(raw_mp, (int, float)) and not isinstance(raw_mp, bool) and raw_mp > 0:
            max_players = int(raw_mp)
            break

    addr_for_geo = (
        ", ".join(p for p in (address, locality) if p and p.lower() not in address.lower())
        if address
        else locality
    )
    is_kl_valid, area_region, sub_area, postcode, excl_reason = classify_geography(
        venue_name, addr_for_geo or address, club_name, f"{title}\n{notes}", country=country
    )
    if not is_kl_valid:
        return None, excl_reason or "non_kl"
    if latitude is not None and longitude is not None and not (2.4 <= latitude <= 3.6 and 101.0 <= longitude <= 102.2):
        # Reject out-of-KL coordinates even if text matched ambiguously
        return None, f"excluded_coords:{latitude},{longitude}"

    # Fee parsing with exact feeType rules:
    # feeType 2 = Per Player; feeType 3 = Total/Split court fee (do NOT use feeAmount as per-player!);
    # feeType 0 = Unspecified (fallback to notes); feeType 1 = Free/Other
    fee_type = meet.get("feeType")
    fee_amount = meet.get("feeAmount")
    fee_currency = str(meet.get("feeCurrency") or "MYR").upper()

    fee_myr: float | None = None
    fee_raw: str | None = None

    if fee_type == 2 and isinstance(fee_amount, (int, float)) and fee_currency == "MYR":
        amt = round(float(fee_amount), 2)
        if amt > 0:
            fee_myr = amt
            fee_raw = f"Per Player MYR {fee_myr:.2f}"
        else:
            fee_myr, fee_raw = parse_fee(notes)
    elif fee_type == 3:
        ignore_amt = float(fee_amount) if isinstance(fee_amount, (int, float)) else None
        fee_myr, fee_raw = parse_fee(notes, ignore_amount=ignore_amt)
    elif fee_type == 1:
        fee_myr, fee_raw = parse_fee(notes)
        if fee_myr is None and isinstance(fee_amount, (int, float)) and float(fee_amount) == 0.0:
            if re.search(r"\bfree\b", notes, re.IGNORECASE):
                fee_myr, fee_raw = 0.0, "Free"
    else:
        fee_myr, fee_raw = parse_fee(notes)

    rate_per_hour_myr: float | None = None
    if fee_myr is not None and duration_hours is not None and duration_hours > 0:
        rate_per_hour_myr = round(fee_myr / duration_hours, 2)

    # DUPR / skill parsing
    s_min = meet.get("minSportLevelValue")
    s_max = meet.get("maxSportLevelValue")
    struct_min = float(s_min) if isinstance(s_min, (int, float)) else None
    struct_max = float(s_max) if isinstance(s_max, (int, float)) else None
    dupr_min, dupr_max, skill_raw, skill_bucket = parse_dupr_and_skill(
        "", title, notes, struct_min=struct_min, struct_max=struct_max
    )

    is_dupr_rated, is_king_court, is_social, format_tags = extract_format_tags(title, notes)
    window_bucket = classify_window_bucket(date_iso, is_ended, ref_date, days)

    from db_store import derive_court_density_and_format

    density = derive_court_density_and_format({
        "title": title,
        "notes": notes,
        "max_players": max_players,
        "duration_hours": duration_hours,
        "fee_myr": fee_myr,
        "rate_per_hour_myr": rate_per_hour_myr,
        "format_tags": format_tags,
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
    })

    record = {
        "meet_code": meet_code,
        "url": canonical_url,
        "title": title,
        "club_name": club_name,
        "club_slug": slug or None,
        "club_url": club_url,
        "date_str": date_str,
        "date_iso": date_iso,
        "day_of_week": day_of_week,
        "is_weekend": is_weekend,
        "start_time_str": start_time_str,
        "start_hour_24": start_hour_24,
        "is_peak": is_peak,
        "duration_hours": duration_hours,
        "is_ended": is_ended,
        "is_cancelled": is_cancelled,
        "window_bucket": window_bucket,
        "venue_name": venue_name,
        "address": address,
        "postcode": postcode,
        "latitude": latitude,
        "longitude": longitude,
        "area_region": area_region,
        "sub_area": sub_area,
        "fee_myr": fee_myr,
        "fee_raw": fee_raw,
        "rate_per_hour_myr": rate_per_hour_myr,
        "max_players": density["max_players"],
        "num_players": num_players,
        "court_count": density["court_count"],
        "pax_per_court": density["pax_per_court"],
        "pax_per_court_source": density["pax_per_court_source"],
        "is_singles": density["is_singles"],
        "play_time_ratio": density["play_time_ratio"],
        "effective_play_hours": density["effective_play_hours"],
        "effective_rate_per_hour_myr": density["effective_rate_per_hour_myr"],
        "dupr_min": dupr_min,
        "dupr_max": dupr_max,
        "skill_raw": skill_raw,
        "skill_bucket": skill_bucket,
        "primary_format": density["primary_format"],
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
        "is_coaching_or_drill": density["is_coaching_or_drill"],
        "format_tags": ", ".join(format_tags),
        "notes": notes[:2000],
        "source_type": source_type,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    return record, None


def parse_meet_page(
    html_text: str,
    canonical_url: str,
    meet_code: str,
    source_type: str,
    ref_date: date,
    days: int,
) -> tuple[dict[str, Any] | None, str | None]:
    """Parse a Reclub meet HTML page (Nuxt 3 primary, HTML/text fallback)."""
    parser = ReclubHTMLInspector()
    parser.feed(html_text)
    parser.close()

    if parser.nuxt_data_raw:
        root = decode_nuxt_payload(parser.nuxt_data_raw)
        if root:
            nuxt_res = _parse_meet_from_nuxt(
                root, canonical_url, meet_code, source_type, ref_date, days
            )
            if nuxt_res is not None:
                return nuxt_res

    # HTML / JSON-LD fallback
    clean_text = parser.get_clean_text()
    if not clean_text:
        return None, "empty_page"

    title_raw = parser.meta.get("og:title") or parser.title or (parser.headings[0] if parser.headings else "")
    title = re.sub(r"\s*\|\s*Reclub\s*$", "", title_raw, flags=re.IGNORECASE).strip()
    if not title or re.search(r"\b(404|Page Not Found|Meet Not Found)\b", title, re.IGNORECASE):
        return None, "not_found_or_invalid"

    is_ended = bool(re.search(r"this\s+meet\s+has\s+ended", clean_text, re.IGNORECASE))

    club_url = ""
    for link in parser.links:
        c_norm = normalize_club_url(link)
        if c_norm:
            club_url = c_norm
            break

    lines = clean_text.splitlines()
    header_window = "\n".join(lines[:25])
    date_str = ""
    date_line_m = re.search(
        r"(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+"
        r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,?\s*20\d{2})?(?:\s*@\s*\d{1,2}:\d{2}\s*(?:AM|PM))?",
        clean_text,
        re.IGNORECASE,
    )
    if date_line_m:
        date_str = date_line_m.group(0).strip()

    venue_name = ""
    address = ""
    for idx, ln in enumerate(lines[:40]):
        if re.search(r"\b\d{5}\b", ln) or re.search(
            r"\b(?:Kuala Lumpur|Selangor|Petaling Jaya|Subang|Puchong|Damansara|Mont Kiara|Chow Kit|Bangsar|Bukit Jalil|Shah Alam|Cyberjaya)\b",
            ln,
            re.IGNORECASE,
        ):
            address = ln
            if idx > 0 and len(lines[idx - 1]) < 80:
                venue_name = lines[idx - 1]
            break

    date_iso, day_of_week = infer_meet_date(date_str, ref_date, is_ended)
    is_weekend = (date.fromisoformat(date_iso).weekday() >= 5) if date_iso else None

    start_time_str, start_hour_24, duration_hours = parse_start_time_and_duration(
        header_window, clean_text, title
    )
    is_peak = (
        bool(is_weekend or (start_hour_24 is not None and start_hour_24 >= 18.0))
        if is_weekend is not None
        else None
    )

    is_kl_valid, area_region, sub_area, postcode, excl_reason = classify_geography(
        venue_name, address, "", clean_text
    )
    if not is_kl_valid:
        return None, excl_reason or "non_kl"

    fee_myr, fee_raw = parse_fee(clean_text)
    rate_per_hour_myr = (
        round(fee_myr / duration_hours, 2)
        if (fee_myr is not None and duration_hours is not None and duration_hours > 0)
        else None
    )

    dupr_min, dupr_max, skill_raw, skill_bucket = parse_dupr_and_skill("", title, clean_text)
    is_dupr_rated, is_king_court, is_social, format_tags = extract_format_tags(title, clean_text)
    window_bucket = classify_window_bucket(date_iso, is_ended, ref_date, days)
    is_cancelled = bool(re.search(r"this\s+meet\s+(?:has\s+been\s+|is\s+)cancel", clean_text, re.IGNORECASE))

    from db_store import derive_court_density_and_format, extract_club_slug

    density = derive_court_density_and_format({
        "title": title,
        "notes": clean_text[:2000],
        "duration_hours": duration_hours,
        "fee_myr": fee_myr,
        "rate_per_hour_myr": rate_per_hour_myr,
        "format_tags": format_tags,
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
    })

    record = {
        "meet_code": meet_code,
        "url": canonical_url,
        "title": title,
        "club_name": "",
        "club_slug": extract_club_slug(club_url),
        "club_url": club_url,
        "date_str": date_str,
        "date_iso": date_iso,
        "day_of_week": day_of_week,
        "is_weekend": is_weekend,
        "start_time_str": start_time_str,
        "start_hour_24": start_hour_24,
        "is_peak": is_peak,
        "duration_hours": duration_hours,
        "is_ended": is_ended,
        "is_cancelled": is_cancelled,
        "window_bucket": window_bucket,
        "venue_name": venue_name,
        "address": address,
        "postcode": postcode,
        "latitude": None,
        "longitude": None,
        "area_region": area_region,
        "sub_area": sub_area,
        "fee_myr": fee_myr,
        "fee_raw": fee_raw,
        "rate_per_hour_myr": rate_per_hour_myr,
        "max_players": density["max_players"],
        "num_players": None,
        "court_count": density["court_count"],
        "pax_per_court": density["pax_per_court"],
        "pax_per_court_source": density["pax_per_court_source"],
        "is_singles": density["is_singles"],
        "play_time_ratio": density["play_time_ratio"],
        "effective_play_hours": density["effective_play_hours"],
        "effective_rate_per_hour_myr": density["effective_rate_per_hour_myr"],
        "dupr_min": dupr_min,
        "dupr_max": dupr_max,
        "skill_raw": skill_raw,
        "skill_bucket": skill_bucket,
        "primary_format": density["primary_format"],
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
        "is_coaching_or_drill": density["is_coaching_or_drill"],
        "format_tags": ", ".join(format_tags),
        "notes": clean_text[:2000],
        "source_type": source_type,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    return record, None


def load_seeds(seeds_path: Path) -> tuple[list[str], list[str], list[str]]:
    """Load club_urls, meet_urls, and collection/community URLs from seed_urls.json."""
    if not seeds_path.exists():
        raise FileNotFoundError(f"Seed file not found: {seeds_path}")
    with seeds_path.open("r", encoding="utf-8") as f:
        data = json.load(f)
    club_urls = [u for u in data.get("club_urls", []) if isinstance(u, str)]
    meet_urls = [u for u in data.get("meet_urls", []) if isinstance(u, str)]
    extra_urls: list[str] = []
    for key in ("collection_urls", "community_urls", "hub_urls"):
        extra_urls.extend(u for u in data.get(key, []) if isinstance(u, str))
    return club_urls, meet_urls, extra_urls


def write_outputs(records: list[dict[str, Any]], out_dir: Path) -> tuple[Path, Path]:
    """Write kl_meets_raw.json and kl_meets_raw.csv with UTF-8 encoding."""
    out_dir.mkdir(parents=True, exist_ok=True)
    json_path = out_dir / "kl_meets_raw.json"
    csv_path = out_dir / "kl_meets_raw.csv"

    bucket_order = {
        "target_4day": 0,
        "benchmark_upcoming": 1,
        "benchmark_recent": 2,
        "undated": 3,
    }
    sorted_records = sorted(
        records,
        key=lambda r: (
            bucket_order.get(r["window_bucket"], 9),
            r.get("date_iso") or "9999-99-99",
            r.get("meet_code") or "",
        ),
    )

    with json_path.open("w", encoding="utf-8") as jf:
        json.dump(sorted_records, jf, indent=2, ensure_ascii=False)

    with csv_path.open("w", encoding="utf-8", newline="") as cf:
        writer = csv.DictWriter(cf, fieldnames=CSV_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for rec in sorted_records:
            writer.writerow(rec)

    return json_path, csv_path


def run_collection(args: argparse.Namespace) -> int:
    start_date_str = args.start_date or datetime.now(MYT).date().isoformat()
    ref_date = date.fromisoformat(start_date_str)
    snapshot_date_str = ref_date.isoformat()
    seeds_path = Path(args.seeds) if args.seeds else None
    out_dir = Path(args.out_dir)

    db_conn = None
    run_id: int | None = None
    if args.db:
        from db_store import (
            finish_run,
            get_active_club_urls,
            get_tracked_upcoming_meet_urls,
            init_db,
            seed_clubs_from_json,
            start_run,
            upsert_meet_and_snapshot,
        )

        db_conn = init_db(Path(args.db))
        if seeds_path and seeds_path.exists():
            # Seed only if clubs table is empty so discovered clubs remain canonical
            existing_club_cnt = db_conn.execute("SELECT COUNT(*) FROM clubs").fetchone()[0]
            if existing_club_cnt == 0:
                seed_clubs_from_json(db_conn, seeds_path)
        run_id = start_run(db_conn, "daily", snapshot_date_str)

    try:
        club_urls_raw: list[str] = []
        meet_urls_raw: list[str] = []
        extra_urls_raw: list[str] = []
        if seeds_path and seeds_path.exists():
            club_urls_raw, meet_urls_raw, extra_urls_raw = load_seeds(seeds_path)

        meet_targets: dict[str, tuple[str, str]] = {}
        if db_conn is not None:
            for tracked_url, tracked_code in get_tracked_upcoming_meet_urls(db_conn, snapshot_date_str):
                norm = normalize_meet_url(tracked_url)
                if norm:
                    meet_targets.setdefault(norm[0], (norm[1], "db_tracked"))

        for raw_u in meet_urls_raw:
            norm = normalize_meet_url(raw_u)
            if norm:
                c_url, code = norm
                meet_targets.setdefault(c_url, (code, "seed_meet"))

        club_targets: set[str] = set()
        if db_conn is not None:
            for cu in get_active_club_urls(db_conn):
                c_norm = normalize_club_url(cu)
                if c_norm:
                    club_targets.add(c_norm)
        for raw_c in club_urls_raw:
            c_norm = normalize_club_url(raw_c)
            if c_norm:
                club_targets.add(c_norm)

        sorted_clubs = sorted(club_targets)
        if args.limit_clubs and args.limit_clubs > 0:
            sorted_clubs = sorted_clubs[: args.limit_clubs]

        fetcher = PoliteFetcher(delay_sec=args.delay, timeout_sec=12.0, retries=1)

        club_fetch_errors = 0
        clubs_scanned = 0
        if args.discover_from_clubs:
            for hub_u in extra_urls_raw:
                html_txt, _st, _err = fetcher.fetch(hub_u)
                if html_txt:
                    m_found, c_found = harvest_reclub_links(html_txt, hub_u)
                    for m_u in m_found:
                        norm = normalize_meet_url(m_u)
                        if norm:
                            meet_targets.setdefault(norm[0], (norm[1], "hub_harvest"))
                    if not (args.limit_clubs and args.limit_clubs > 0):
                        club_targets.update(c_found)
                        sorted_clubs = sorted(club_targets)

            if sorted_clubs:
                total_clubs = len(sorted_clubs)
                print(
                    f"Discovering meets from {total_clubs} club pages (max_workers={args.max_workers})...",
                    flush=True,
                )
                done_clubs = 0
                with ThreadPoolExecutor(max_workers=args.max_workers) as pool:
                    fut_map = {pool.submit(fetcher.fetch, cu): cu for cu in sorted_clubs}
                    for fut in as_completed(fut_map):
                        done_clubs += 1
                        clubs_scanned += 1
                        cu = fut_map[fut]
                        html_txt, _st, err = fut.result()
                        if err or not html_txt:
                            club_fetch_errors += 1
                        else:
                            m_found, _ = harvest_reclub_links(html_txt)
                            for m_u in m_found:
                                norm = normalize_meet_url(m_u)
                                if norm:
                                    meet_targets.setdefault(norm[0], (norm[1], "club_harvest"))
                            if db_conn is not None:
                                from db_store import extract_club_slug, now_utc_iso

                                c_slug = extract_club_slug(cu)
                                if c_slug:
                                    db_conn.execute(
                                        "UPDATE clubs SET last_crawled_at = ? WHERE club_slug = ?",
                                        (now_utc_iso(), c_slug),
                                    )
                        if done_clubs % 100 == 0 or done_clubs == total_clubs:
                            print(
                                f"  Clubs scanned: {done_clubs}/{total_clubs} (total unique meets: {len(meet_targets)}, errors: {club_fetch_errors})",
                                flush=True,
                            )

        meet_items = sorted(meet_targets.items())
        if args.limit_meets and args.limit_meets > 0:
            meet_items = meet_items[: args.limit_meets]

        total_meets = len(meet_items)
        print(f"Total unique candidate meet URLs to fetch: {total_meets}", flush=True)

        records_by_url: dict[str, dict[str, Any]] = {}
        excluded_counts: dict[str, int] = {}
        done_meets = 0

        with ThreadPoolExecutor(max_workers=args.max_workers) as pool:
            fut_map = {
                pool.submit(fetcher.fetch, c_url): (c_url, code, src)
                for c_url, (code, src) in meet_items
            }
            for fut in as_completed(fut_map):
                done_meets += 1
                c_url, code, src = fut_map[fut]
                html_txt, _st, err = fut.result()
                if err or not html_txt:
                    excluded_counts["fetch_error"] = excluded_counts.get("fetch_error", 0) + 1
                else:
                    rec, excl_reason = parse_meet_page(
                        html_txt, c_url, code, src, ref_date, args.days
                    )
                    if rec is None:
                        reason_key = excl_reason or "excluded_other"
                        excluded_counts[reason_key] = excluded_counts.get(reason_key, 0) + 1
                    else:
                        records_by_url[c_url] = rec

                if done_meets % 100 == 0 or done_meets == total_meets:
                    print(
                        f"  Meets processed: {done_meets}/{total_meets} (kept: {len(records_by_url)})",
                        flush=True,
                    )

        records = list(records_by_url.values())

        db_upserted = 0
        if db_conn is not None:
            for rec in records:
                upsert_meet_and_snapshot(db_conn, rec, snapshot_date=snapshot_date_str)
                db_upserted += 1
            db_conn.commit()
            print(f"Upserted {db_upserted} meets & snapshots into SQLite DB: {args.db}")

        if not args.skip_flat_files:
            json_path, csv_path = write_outputs(records, out_dir)
            print(f"Wrote JSON: {json_path}")
            print(f"Wrote CSV:  {csv_path}")

        by_bucket: dict[str, int] = {}
        by_region: dict[str, int] = {}
        for r in records:
            by_bucket[r["window_bucket"]] = by_bucket.get(r["window_bucket"], 0) + 1
            by_region[r["area_region"]] = by_region.get(r["area_region"], 0) + 1

        print(f"Kept Greater KL / Klang Valley meets: {len(records)}")
        print(f"  By window_bucket: {json.dumps(by_bucket, ensure_ascii=False)}")
        print(f"  By area_region:   {json.dumps(by_region, ensure_ascii=False)}")
        print(f"Excluded / failed counts: {json.dumps(excluded_counts, ensure_ascii=False)}")
        print(f"Club fetch errors: {club_fetch_errors}")

        if db_conn is not None and run_id is not None:
            fetch_errs = club_fetch_errors + excluded_counts.get("fetch_error", 0)
            status = "ok" if db_upserted > 0 else "partial"
            finish_run(
                db_conn,
                run_id,
                clubs_scanned=clubs_scanned,
                meets_fetched=total_meets,
                meets_upserted=db_upserted,
                snapshots_written=db_upserted,
                fetch_errors=fetch_errs,
                status=status,
                notes=json.dumps({"by_bucket": by_bucket, "excluded": excluded_counts}, ensure_ascii=False)[:1000],
            )
        return 0
    except Exception as exc:
        if db_conn is not None and run_id is not None:
            from db_store import finish_run

            finish_run(db_conn, run_id, status="failed", notes=str(exc)[:500])
        raise
    finally:
        if db_conn is not None:
            db_conn.close()


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Collect & normalize public Reclub Greater KL / Klang Valley pickleball meets."
    )
    p.add_argument(
        "--start-date",
        default=None,
        help="Start date of primary target window in YYYY-MM-DD (default: today in MYT)",
    )
    p.add_argument(
        "--days",
        type=int,
        default=4,
        help="Number of days in primary target window (default: 4)",
    )
    p.add_argument(
        "--seeds",
        default="reclub_kl_intel/data/seed_urls.json",
        help="Path to seed_urls.json (default: reclub_kl_intel/data/seed_urls.json)",
    )
    p.add_argument(
        "--db",
        default=None,
        help="Optional SQLite DB path to read clubs/tracked meets and upsert meets + snapshots",
    )
    p.add_argument(
        "--out-dir",
        default="reclub_kl_intel/data",
        help="Output directory for kl_meets_raw.json and kl_meets_raw.csv",
    )
    p.add_argument(
        "--skip-flat-files",
        action="store_true",
        help="Skip writing kl_meets_raw.json and kl_meets_raw.csv (useful when writing directly to --db)",
    )
    p.add_argument(
        "--max-workers",
        type=int,
        default=4,
        help="Maximum concurrent HTTP worker threads (default: 4)",
    )
    p.add_argument(
        "--delay",
        type=float,
        default=0.3,
        help="Polite delay in seconds between HTTP requests (default: 0.3)",
    )
    p.add_argument(
        "--limit-clubs",
        type=int,
        default=0,
        help="Cap number of clubs scanned (0 = unlimited, useful for smoke tests)",
    )
    p.add_argument(
        "--limit-meets",
        type=int,
        default=0,
        help="Cap number of candidate meets fetched (0 = unlimited, useful for smoke tests)",
    )
    p.add_argument(
        "--discover-from-clubs",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Fetch club pages and harvest linked /m/ meet URLs (default: true)",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    return run_collection(args)


if __name__ == "__main__":
    raise SystemExit(main())

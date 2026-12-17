#!/usr/bin/env python3
"""Refresh Greater KL / Klang Valley Reclub Pickleball Market Insights data.

Runs in two modes using Python 3.12 standard library only (zero pip deps):
1. Live mode (default, for daily GitHub Actions cron):
   - Computes start_date = today in MYT (UTC+8), days = 4
   - Discovers KL / Selangor pickleball clubs live from public Reclub community hubs
   - Harvests club /m/ activities and parses Nuxt 3 __NUXT_DATA__ SSR + HTML fallbacks
   - Applies Greater KL geography filter, normalizes fees/rates/DUPR/formats
   - Safety guardrail: exits non-zero without overwriting output if < 20 KL meets found
2. Offline --from-raw <path> mode:
   - Deterministically transforms an existing kl_meets_raw.json into
     market_insights_data.json with zero network calls.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
import html
from html.parser import HTMLParser
import json
import math
from pathlib import Path
import re
import sys
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

# Ensure UTF-8 console output on Windows PowerShell 5.1
for _stream in (sys.stdout, sys.stderr):
    _reconf = getattr(_stream, "reconfigure", None)
    if callable(_reconf):
        try:
            _reconf(encoding="utf-8", errors="replace")
        except Exception:
            pass

MYT = timezone(timedelta(hours=8))

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

SEED_HUB_URLS = [
    "https://reclub.co/communities/my/kuala-lumpur",
    "https://reclub.co/communities/my/selangor",
    "https://reclub.co/communities/my/wilayah-persekutuan-kuala-lumpur/kuala-lumpur",
    "https://reclub.co/communities/my/kuala-lumpur/kuala-lumpur",
    "https://reclub.co/communities/my/kuala-lumpur/petaling-jaya",
    "https://reclub.co/communities/my/kuala-lumpur/mont-kiara",
    "https://reclub.co/communities/my/kuala-lumpur/bangsar",
    "https://reclub.co/communities/my/kuala-lumpur/bukit-jalil",
    "https://reclub.co/communities/my/kuala-lumpur/kepong",
    "https://reclub.co/communities/my/kuala-lumpur/setapak",
    "https://reclub.co/communities/my/kuala-lumpur/cheras",
    "https://reclub.co/communities/my/selangor/petaling-jaya",
    "https://reclub.co/communities/my/selangor/shah-alam",
    "https://reclub.co/communities/my/selangor/subang-jaya",
    "https://reclub.co/communities/my/selangor/majlis-bandaraya-subang-jaya",
    "https://reclub.co/communities/my/selangor/puchong",
    "https://reclub.co/communities/my/selangor/klang",
    "https://reclub.co/communities/my/selangor/kajang",
    "https://reclub.co/communities/my/selangor/cyberjaya",
    "https://reclub.co/communities/my/selangor/ampang",
    "https://reclub.co/communities/my/selangor/cheras",
]

SKILL_BUCKETS = (
    "Open / All Levels / Unspecified",
    "Beginner (<2.5)",
    "Low Intermediate (2.5–2.99)",
    "Intermediate (3.0–3.49)",
    "Advanced (3.5+)",
)

REGIONS = ("KL City", "Selangor / Klang Valley")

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
    """Lightweight stdlib HTML parser collecting text, links, meta tags, and __NUXT_DATA__."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title: str = ""
        self.meta: dict[str, str] = {}
        self.links: list[str] = []
        self.text_chunks: list[str] = []
        self.nuxt_data_raw: str | None = None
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
            if attr_map.get("id", "") == "__NUXT_DATA__":
                self._capture_script_kind = "nuxt_data"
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
    """Thread-safe HTTP fetcher with polite per-request delay and transient retries."""

    def __init__(self, delay_sec: float = 0.15, timeout_sec: float = 15.0, retries: int = 1) -> None:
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
                    return raw_bytes.decode(charset, errors="replace"), status, None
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


def harvest_hub_page(html_text: str, base_url: str = "https://reclub.co") -> tuple[set[str], set[str]]:
    """Extract KL/Selangor pickleball club URLs and child hub URLs from a Reclub geo-hub page."""
    clubs: set[str] = set()
    child_hubs: set[str] = set()

    nuxt_m = re.search(
        r'<script[^>]+id=["\']__NUXT_DATA__["\'][^>]*>(.*?)</script>',
        html_text,
        re.IGNORECASE | re.DOTALL,
    )
    if nuxt_m:
        root = decode_nuxt_payload(nuxt_m.group(1))
        if root and isinstance(root.get("data"), dict):
            for k, val in root["data"].items():
                if not isinstance(val, dict):
                    continue
                page = val.get("page") if k.startswith("geo-hub-") and isinstance(val.get("page"), dict) else None
                if page:
                    for ci in page.get("topClubs") or []:
                        if not isinstance(ci, dict):
                            continue
                        sport_id = ci.get("sportId")
                        if sport_id is not None and sport_id != 36:
                            continue
                        num_meets = ci.get("numMeets")
                        if isinstance(num_meets, int) and num_meets == 0:
                            continue
                        slug = str(ci.get("slug") or "").lstrip("@")
                        if slug:
                            clubs.add(f"https://reclub.co/clubs/@{slug}")
                    for ch in page.get("children") or []:
                        if isinstance(ch, dict) and isinstance(ch.get("path"), str):
                            path = ch["path"].strip("/")
                            if path.startswith("my/"):
                                child_hubs.add(f"https://reclub.co/communities/{path}")

    if not clubs:
        for m in re.finditer(r"(?:https?://(?:www\.)?reclub\.co)?(/clubs/[@A-Za-z0-9_.-]+)", html_text):
            c_norm = normalize_club_url(m.group(0))
            if c_norm:
                clubs.add(urljoin(base_url, c_norm))

    return clubs, child_hubs


def harvest_club_meets(html_text: str) -> set[str]:
    """Extract normalized /m/<CODE> URLs from a Reclub club page."""
    meets: set[str] = set()
    for m in re.finditer(r"(?:https?://(?:www\.)?reclub\.co)?/m/([A-Za-z0-9_-]{4,16})", html_text):
        norm = normalize_meet_url(m.group(0))
        if norm:
            meets.add(norm[0])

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
    return meets


def infer_meet_date(date_text: str, ref_date: date, is_ended: bool) -> tuple[str | None, str | None]:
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
    is_cancelled: bool,
    start_date: date,
    days: int,
) -> str:
    """Strictly isolate active primary target_4day meets from benchmark/ended meets."""
    if not date_iso:
        return "undated"
    try:
        meet_dt = date.fromisoformat(date_iso)
    except ValueError:
        return "undated"

    end_date = start_date + timedelta(days=days - 1)
    if is_ended or is_cancelled or meet_dt < start_date:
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


def parse_start_hour_24(time_str: str | None) -> float | None:
    """Parse start hour in 24h decimal form from time strings like '7:55 PM' or '20:00'."""
    if not time_str:
        return None
    s = time_str.strip()
    m = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b", s, flags=re.IGNORECASE)
    if m:
        hh = int(m.group(1))
        mm = int(m.group(2) or 0)
        ampm = m.group(3).upper()
        if ampm == "PM" and hh != 12:
            hh += 12
        elif ampm == "AM" and hh == 12:
            hh = 0
        return round(hh + mm / 60.0, 2)
    m24 = re.search(r"\b([01]?\d|2[0-3]):([0-5]\d)\b", s)
    if m24:
        return round(int(m24.group(1)) + int(m24.group(2)) / 60.0, 2)
    return None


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

    loc_text = " | ".join(part for part in (address, venue_name, club_name) if part)
    combined_for_exclusion = f"{loc_text}\n{full_text[:1500]}"

    postcode: str | None = None
    pc_m = re.search(r"\b(\d{5})\b", loc_text)
    if pc_m:
        postcode = pc_m.group(1)

    for pat, label in EXCLUDED_REGIONS:
        if re.search(pat, loc_text, re.IGNORECASE):
            return False, None, None, postcode, f"excluded_region:{label}"

    if postcode:
        pc_num = int(postcode)
        if 50000 <= pc_num <= 60999:
            sub = _match_sub_area(loc_text, KL_CITY_PATTERNS) or "Kuala Lumpur"
            return True, "KL City", sub, postcode, None
        if (40000 <= pc_num <= 48999) or (62000 <= pc_num <= 63999) or (68000 <= pc_num <= 68999):
            sub = _match_sub_area(loc_text, SELANGOR_PATTERNS) or "Selangor / Klang Valley"
            return True, "Selangor / Klang Valley", sub, postcode, None
        return False, None, None, postcode, f"excluded_postcode:{postcode}"

    kl_sub = _match_sub_area(loc_text, KL_CITY_PATTERNS)
    if kl_sub:
        return True, "KL City", kl_sub, postcode, None

    sel_sub = _match_sub_area(loc_text, SELANGOR_PATTERNS)
    if sel_sub:
        return True, "Selangor / Klang Valley", sel_sub, postcode, None

    for pat, label in EXCLUDED_REGIONS:
        if re.search(pat, combined_for_exclusion, re.IGNORECASE):
            return False, None, None, postcode, f"excluded_region:{label}"

    kl_sub_broad = _match_sub_area(full_text[:2000], KL_CITY_PATTERNS)
    if kl_sub_broad:
        return True, "KL City", kl_sub_broad, postcode, None

    sel_sub_broad = _match_sub_area(full_text[:2000], SELANGOR_PATTERNS)
    if sel_sub_broad:
        return True, "Selangor / Klang Valley", sel_sub_broad, postcode, None

    if re.search(r"\b(?:KL|Klang Valley)\b", combined_for_exclusion):
        return True, "KL City", "Kuala Lumpur", postcode, None

    return False, None, None, postcode, "unknown_or_non_kl_region"


def parse_fee(full_text: str, ignore_amount: float | None = None) -> tuple[float | None, str | None]:
    """Extract per-player fee_myr and fee_raw from text."""
    per_player_m = re.search(
        r"Per\s+Player\s*[:\-]?\s*(?:MYR|RM)\s*(\d+(?:\.\d{1,2})?)",
        full_text,
        re.IGNORECASE,
    )
    if per_player_m:
        return round(float(per_player_m.group(1)), 2), per_player_m.group(0).strip()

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

    for m in re.finditer(r"\b(MYR|RM)\s*(\d+(?:\.\d{1,2})?)\b", full_text, re.IGNORECASE):
        val = round(float(m.group(2)), 2)
        if ignore_amount is not None and abs(val - ignore_amount) <= 0.01:
            continue
        if 5.0 <= val <= 150.0:
            return val, m.group(0).strip()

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

    dupr_min = struct_min
    dupr_max = struct_max
    if text_min is not None:
        if dupr_min is None or (text_min >= dupr_min and abs(text_min - dupr_min) <= 0.45):
            dupr_min = text_min
    if dupr_max is None and text_max is not None:
        dupr_max = text_max

    bucket = _map_skill_bucket(dupr_min, dupr_max, text_skill_raw, title)
    return dupr_min, dupr_max, text_skill_raw or bucket, bucket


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
    if re.search(r"\b(?:drills?|drilling|ball\s*machine|pusun)\b", combined, re.IGNORECASE):
        tags.append("Drilling")
    if re.search(r"\b(?:coach\w*|clinic|lessons?|masterclass|bootcamp|1[- ]?(?:to|on)[- ]?[1234]|private\s+coach)\b", combined, re.IGNORECASE):
        tags.append("Coaching")
    if re.search(r"\b(?:tournament|league|challenge)\b", combined, re.IGNORECASE):
        tags.append("Competitive/Challenge")
    return is_dupr, is_king, is_social, tags


_COURT_WORD_NUMS: dict[str, int] = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
}

_EXPLICIT_PAX_RANGE_RE = re.compile(
    r"\b(\d{1,2})\s*[-–/to]+\s*(\d{1,2})\s*(?:pax|p|players?|persons?|ppl)?\s*(?:/|per)\s*(?:court|ct|crt)\b",
    re.IGNORECASE,
)
_EXPLICIT_PAX_SINGLE_RE = re.compile(
    r"(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:pax|p|players?|persons?|ppl)?\s*(?:/|per)\s*(?:court|ct|crt)\b",
    re.IGNORECASE,
)
_COURT_QTY_RE = re.compile(
    r"(?<!per\s)(?<!/\s)\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+"
    r"(?:covered|indoor|outdoor|vip|v\.i\.p\.?|social|king|elite|tournament|standard|pro|pickleball|training|aircond|shaded|open|new)?\s*"
    r"(?:courts?|cts?)\b(?!\s*per\b)",
    re.IGNORECASE,
)
_COURT_LIST_LINE_RE = re.compile(
    r"\bcourts?\s*[:\-–#]?\s*([^\n]+)",
    re.IGNORECASE,
)
_COURT_RANGE_RE = re.compile(
    r"\b(\d{1,2})\s*[-–to]+\s*(\d{1,2})\b(?!\s*(?:am|pm|hr|hrs|hours?|min|mins|pax|pts?|points?))",
    re.IGNORECASE,
)


def _normalize_court_text(text: str) -> str:
    # Normalize emoji keycaps (e.g., 3⃣,4⃣,5⃣ -> 3,4,5)
    cleaned = text.replace("\ufe0f", "").replace("\u20e3", "")
    return cleaned


def parse_court_count(text: str) -> tuple[int | None, bool]:
    """Infer total court count from notes/title text: (court_count, is_single_named_id)."""
    if not text:
        return None, False
    norm = _normalize_court_text(text)

    # 1. Explicit numeric/word court quantities across lines (e.g. "2 Covered courts", "1 King Court + 4 Social Courts")
    qty_sum = 0
    qty_hits = 0
    for line in norm.splitlines():
        line_s = line.strip()
        if not line_s:
            continue
        # Skip ratios like "6 pax per court" or "RM20/court"
        if re.search(r"(?:pax|players?|persons?|ppl|rm)\s*/?\s*(?:per\s+)?courts?\b", line_s, re.IGNORECASE):
            # Still inspect substrings not attached to per-court
            line_s = re.sub(
                r"\b\d+\s*(?:pax|p|players?|persons?|ppl)?\s*(?:/|per)\s*(?:courts?|cts?)\b",
                "",
                line_s,
                flags=re.IGNORECASE,
            )
        for m in _COURT_QTY_RE.finditer(line_s):
            raw_num = m.group(1).lower()
            val = _COURT_WORD_NUMS.get(raw_num) if raw_num in _COURT_WORD_NUMS else int(raw_num)
            if 1 <= val <= 20:
                qty_sum += val
                qty_hits += 1
    if qty_hits > 0 and 1 <= qty_sum <= 24:
        return qty_sum, False

    # 2. Explicit enumerated court lists (e.g., "Court: Elite 1,2,3, s8,s9", "Court 1-4", "ViP Court #5, #6 & #11")
    best_list_count: int | None = None
    saw_single_named = False
    for line in norm.splitlines():
        for m in _COURT_LIST_LINE_RE.finditer(line):
            seg = m.group(1).strip()
            # Cut off trailing parenthetical explanations/fees/times
            seg = re.split(r"\b(?:RM|fee|time|date|max|limit|pax|players?|tbc|will\s+be)\b|\(|\|", seg, maxsplit=1, flags=re.IGNORECASE)[0].strip()
            if not seg or re.search(r"\btbc\b|\btba\b|\brandom\b", seg, re.IGNORECASE):
                continue
            # Check explicit numeric range like "1-4" or "3 - 6"
            rng_m = _COURT_RANGE_RE.search(seg)
            if rng_m:
                lo, hi = int(rng_m.group(1)), int(rng_m.group(2))
                if 1 <= lo <= 30 and lo < hi <= 30 and (hi - lo) <= 15:
                    cnt = hi - lo + 1
                    best_list_count = max(best_list_count or 0, cnt)
                    continue
            # Split by comma / & / and / /
            parts = [p.strip(" .#:-") for p in re.split(r"[,&/]|\band\b", seg, flags=re.IGNORECASE)]
            valid_tokens = [
                p for p in parts
                if p and len(p) <= 18 and re.search(r"(?:^#?\d{1,2}$|^[a-z]{1,4}\s*#?\d{1,2}$|\b\d{1,2}$|^[A-Za-z]$)", p, re.IGNORECASE)
            ]
            if len(valid_tokens) >= 2:
                best_list_count = max(best_list_count or 0, min(len(valid_tokens), 20))
            elif len(valid_tokens) == 1:
                if best_list_count is None:
                    best_list_count = 1
                    saw_single_named = True

    if best_list_count is not None:
        return best_list_count, (best_list_count == 1 and saw_single_named)
    return None, False


def extract_court_density(
    title: str,
    notes: str,
    num_players: Any = None,
    match_config: Any = None,
) -> dict[str, Any]:
    """Extract max_players, court_count, pax_per_court, pax_per_court_source, and is_singles."""
    is_singles = bool(re.search(r"\bsingles?\b", title or "", re.IGNORECASE))
    max_players = int(num_players) if isinstance(num_players, (int, float)) and not isinstance(num_players, bool) and int(num_players) > 0 else None

    pax_per_court: float | None = None
    court_count: int | None = None
    source: str | None = None

    # Priority 1: Explicit "X pax/court" or "X/court" in title first, then notes
    for blob in (_normalize_court_text(title or ""), _normalize_court_text(notes or "")):
        if not blob:
            continue
        rm = _EXPLICIT_PAX_RANGE_RE.search(blob)
        if rm:
            a, b = float(rm.group(1)), float(rm.group(2))
            if 2.0 <= a <= 14.0 and 2.0 <= b <= 14.0 and abs(b - a) <= 4.0:
                pax_per_court = round((a + b) / 2.0, 1)
                source = "explicit"
                break
        sm = _EXPLICIT_PAX_SINGLE_RE.search(blob)
        if sm:
            val = float(sm.group(1))
            if 2.0 <= val <= 14.0:
                pax_per_court = round(val, 1)
                source = "explicit"
                break

    if pax_per_court is not None and max_players:
        court_count = max(1, round(max_players / pax_per_court))

    # Priority 2: Reclub matchConfig.sublocations court count
    if pax_per_court is None and isinstance(match_config, dict) and max_players:
        subs = match_config.get("sublocations")
        if isinstance(subs, list) and 1 <= len(subs) <= 24:
            c = len(subs)
            ratio = round(max_players / c, 1)
            min_ok = 2.0 if is_singles else 3.0
            if min_ok <= ratio <= 12.0:
                court_count = c
                pax_per_court = ratio
                source = "match_config"

    # Priority 3: Notes / title court count + max_players division
    parsed_c, is_single_named = parse_court_count(f"{title or ''}\n{notes or ''}")
    if pax_per_court is None and parsed_c is not None and parsed_c >= 1 and max_players:
        if not (is_single_named and max_players > 10):
            ratio = round(max_players / parsed_c, 1)
            min_ok = 2.0 if is_singles else 3.5
            if min_ok <= ratio <= 11.5:
                court_count = parsed_c
                pax_per_court = ratio
                source = "notes_courts"

    # Priority 4: Single-court cap directly implied by small max_players
    if pax_per_court is None and max_players:
        cap_ok = (2 <= max_players <= 6) if is_singles else (4 <= max_players <= 9)
        if cap_ok and (parsed_c is None or parsed_c == 1):
            court_count = 1
            pax_per_court = float(max_players)
            source = "single_court_cap"

    if court_count is None and parsed_c is not None:
        court_count = parsed_c

    return {
        "max_players": max_players,
        "court_count": court_count,
        "pax_per_court": round(pax_per_court, 1) if pax_per_court is not None else None,
        "pax_per_court_source": source,
        "is_singles": is_singles,
    }


def _parse_bool(val: Any) -> bool:
    if isinstance(val, str):
        return val.strip().lower() == "true"
    return bool(val)


def _parse_meet_from_nuxt(
    root: dict[str, Any],
    canonical_url: str,
    meet_code: str,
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

    sport_obj = meet.get("sport") if isinstance(meet.get("sport"), dict) else {}
    sport_key = sport_obj.get("key")
    sport_id = meet.get("sportId")
    if (sport_key and sport_key != "pickleball") or (sport_id is not None and sport_id != 36):
        return None, f"non_pickleball_sport:{sport_key or sport_id}"

    if _parse_bool(meet.get("isCancelled")):
        return None, "cancelled_meet"

    title = " ".join(str(meet.get("name") or "").split())
    notes = str(meet.get("notes") or "")
    if not title:
        return None, "missing_title"

    club_name = " ".join(str(group.get("name") or "").split())
    slug = str(group.get("slug") or "").lstrip("@")
    club_url = f"https://reclub.co/clubs/@{slug}" if slug else ""

    start_ts = meet.get("startDatetime")
    date_iso: str | None = None
    day_of_week: str | None = None
    is_weekend: bool | None = None
    start_time_str: str | None = None
    start_hour_24: float | None = None

    if isinstance(start_ts, (int, float)) and start_ts > 0:
        dt_myt = datetime.fromtimestamp(float(start_ts), tz=MYT)
        date_iso = dt_myt.date().isoformat()
        day_of_week = WEEKDAY_NAMES[dt_myt.weekday()]
        is_weekend = dt_myt.weekday() >= 5
        start_time_str = dt_myt.strftime("%I:%M %p").lstrip("0")
        start_hour_24 = round(dt_myt.hour + dt_myt.minute / 60.0, 2)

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
    is_peak: bool | None = (
        bool(is_weekend or (start_hour_24 is not None and start_hour_24 >= 18.0))
        if is_weekend is not None
        else None
    )

    venue_obj = meet.get("venue") if isinstance(meet.get("venue"), dict) else {}
    venue_name = " ".join(str(venue_obj.get("name") or "").split())
    loc_obj = venue_obj.get("location") if isinstance(venue_obj.get("location"), dict) else {}
    address = " ".join(str(loc_obj.get("address") or "").split())
    locality = " ".join(str(loc_obj.get("locality") or "").split())
    country = " ".join(str(loc_obj.get("country") or "").split())

    addr_for_geo = (
        ", ".join(p for p in (address, locality) if p and p.lower() not in address.lower())
        if address
        else locality
    )
    is_kl_valid, area_region, sub_area, _postcode, excl_reason = classify_geography(
        venue_name, addr_for_geo or address, club_name, f"{title}\n{notes}", country=country
    )
    if not is_kl_valid:
        return None, excl_reason or "non_kl"

    fee_type = meet.get("feeType")
    fee_amount = meet.get("feeAmount")
    fee_currency = str(meet.get("feeCurrency") or "MYR").upper()

    fee_myr: float | None = None
    if fee_type == 2 and isinstance(fee_amount, (int, float)) and fee_currency == "MYR":
        amt = round(float(fee_amount), 2)
        if amt > 0:
            fee_myr = amt
        else:
            fee_myr, _ = parse_fee(notes)
    elif fee_type == 3:
        ignore_amt = float(fee_amount) if isinstance(fee_amount, (int, float)) else None
        fee_myr, _ = parse_fee(notes, ignore_amount=ignore_amt)
    elif fee_type == 1:
        fee_myr, _ = parse_fee(notes)
        if fee_myr is None and isinstance(fee_amount, (int, float)) and float(fee_amount) == 0.0:
            if re.search(r"\bfree\b", notes, re.IGNORECASE):
                fee_myr = 0.0
    else:
        fee_myr, _ = parse_fee(notes)

    rate_per_hour_myr: float | None = (
        round(fee_myr / duration_hours, 2)
        if (fee_myr is not None and duration_hours is not None and duration_hours > 0)
        else None
    )

    s_min = meet.get("minSportLevelValue")
    s_max = meet.get("maxSportLevelValue")
    struct_min = float(s_min) if isinstance(s_min, (int, float)) else None
    struct_max = float(s_max) if isinstance(s_max, (int, float)) else None
    dupr_min, dupr_max, skill_raw, skill_bucket = parse_dupr_and_skill(
        "", title, notes, struct_min=struct_min, struct_max=struct_max
    )

    is_dupr_rated, is_king_court, is_social, format_tags = extract_format_tags(title, notes)
    density = extract_court_density(title, notes, meet.get("numPlayers"), meet.get("matchConfig"))
    window_bucket = classify_window_bucket(date_iso, is_ended, False, ref_date, days)

    return {
        "meet_code": meet_code,
        "url": canonical_url,
        "title": title,
        "club_name": club_name,
        "club_url": club_url,
        "date_iso": date_iso,
        "day_of_week": day_of_week,
        "is_weekend": is_weekend,
        "start_time_str": start_time_str,
        "start_hour_24": start_hour_24,
        "is_peak": is_peak,
        "duration_hours": duration_hours,
        "is_ended": is_ended,
        "is_cancelled": False,
        "window_bucket": window_bucket,
        "venue_name": venue_name,
        "area_region": area_region,
        "sub_area": sub_area,
        "fee_myr": fee_myr,
        "rate_per_hour_myr": rate_per_hour_myr,
        "dupr_min": dupr_min,
        "dupr_max": dupr_max,
        "skill_raw": skill_raw,
        "skill_bucket": skill_bucket,
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
        "format_tags": ", ".join(format_tags),
        **density,
    }, None


def parse_meet_page(
    html_text: str,
    canonical_url: str,
    meet_code: str,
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
            nuxt_res = _parse_meet_from_nuxt(root, canonical_url, meet_code, ref_date, days)
            if nuxt_res is not None:
                return nuxt_res

    clean_text = parser.get_clean_text()
    if not clean_text:
        return None, "empty_page"

    title_raw = parser.meta.get("og:title") or parser.title or (parser.headings[0] if parser.headings else "")
    title = re.sub(r"\s*\|\s*Reclub\s*$", "", title_raw, flags=re.IGNORECASE).strip()
    if not title or re.search(r"\b(404|Page Not Found|Meet Not Found)\b", title, re.IGNORECASE):
        return None, "not_found_or_invalid"

    is_ended = bool(re.search(r"this\s+meet\s+has\s+ended", clean_text, re.IGNORECASE))
    is_cancelled = bool(re.search(r"this\s+meet\s+(?:was|has\s+been)\s+cancel(?:led|ed)", clean_text, re.IGNORECASE))
    if is_cancelled:
        return None, "cancelled_meet"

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

    is_kl_valid, area_region, sub_area, _postcode, excl_reason = classify_geography(
        venue_name, address, "", clean_text
    )
    if not is_kl_valid:
        return None, excl_reason or "non_kl"

    fee_myr, _ = parse_fee(clean_text)
    rate_per_hour_myr = (
        round(fee_myr / duration_hours, 2)
        if (fee_myr is not None and duration_hours is not None and duration_hours > 0)
        else None
    )
    dupr_min, dupr_max, skill_raw, skill_bucket = parse_dupr_and_skill("", title, clean_text)
    is_dupr_rated, is_king_court, is_social, format_tags = extract_format_tags(title, clean_text)
    density = extract_court_density(title, clean_text, None, None)
    window_bucket = classify_window_bucket(date_iso, is_ended, False, ref_date, days)

    return {
        "meet_code": meet_code,
        "url": canonical_url,
        "title": title,
        "club_name": "",
        "club_url": "",
        "date_iso": date_iso,
        "day_of_week": day_of_week,
        "is_weekend": is_weekend,
        "start_time_str": start_time_str,
        "start_hour_24": start_hour_24,
        "is_peak": is_peak,
        "duration_hours": duration_hours,
        "is_ended": is_ended,
        "is_cancelled": False,
        "window_bucket": window_bucket,
        "venue_name": venue_name,
        "area_region": area_region,
        "sub_area": sub_area,
        "fee_myr": fee_myr,
        "rate_per_hour_myr": rate_per_hour_myr,
        "dupr_min": dupr_min,
        "dupr_max": dupr_max,
        "skill_raw": skill_raw,
        "skill_bucket": skill_bucket,
        "is_dupr_rated": is_dupr_rated,
        "is_king_court": is_king_court,
        "is_social": is_social,
        "format_tags": ", ".join(format_tags),
        **density,
    }, None


def to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        f = float(value)
        return f if math.isfinite(f) else None
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned or cleaned.lower() in {"null", "none", "n/a", "na", "-"}:
            return None
        cleaned = re.sub(r"^(MYR|RM)\s*", "", cleaned, flags=re.IGNORECASE).replace(",", "")
        try:
            f = float(cleaned)
            return f if math.isfinite(f) else None
        except ValueError:
            return None
    return None


def linear_percentile(sorted_vals: list[float], q: float) -> float | None:
    n = len(sorted_vals)
    if n == 0:
        return None
    if n == 1:
        return sorted_vals[0]
    pos = q * (n - 1)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return sorted_vals[lo]
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def compute_numeric_stats(total_count: int, raw_values: list[float | None]) -> dict[str, Any]:
    vals = sorted(v for v in raw_values if v is not None and math.isfinite(v))
    priced_count = len(vals)
    if priced_count == 0:
        return {
            "count": total_count,
            "priced_count": 0,
            "mean": None,
            "median": None,
            "p25": None,
            "p75": None,
            "min": None,
            "max": None,
        }
    return {
        "count": total_count,
        "priced_count": priced_count,
        "mean": round(sum(vals) / priced_count, 2),
        "median": round(linear_percentile(vals, 0.50), 2),  # type: ignore[arg-type]
        "p25": round(linear_percentile(vals, 0.25), 2),  # type: ignore[arg-type]
        "p75": round(linear_percentile(vals, 0.75), 2),  # type: ignore[arg-type]
        "min": round(vals[0], 2),
        "max": round(vals[-1], 2),
    }


def compute_metric_pair(records: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(records)
    return {
        "fee_myr": compute_numeric_stats(n, [r["fee_myr"] for r in records]),
        "rate_per_hour_myr": compute_numeric_stats(n, [r["rate_per_hour_myr"] for r in records]),
    }


def normalize_skill_bucket(raw_bucket: str | None, dupr_min: float | None, skill_raw: str | None) -> str:
    if raw_bucket:
        rb = raw_bucket.strip()
        for b in SKILL_BUCKETS:
            if rb == b or rb.replace("-", "–") == b:
                return b
        low = rb.lower()
        if "beginner" in low or "<2.5" in low:
            return "Beginner (<2.5)"
        if "low intermediate" in low or "2.5" in low:
            return "Low Intermediate (2.5–2.99)"
        if "intermediate" in low or "3.0" in low:
            return "Intermediate (3.0–3.49)"
        if "advanced" in low or "3.5" in low or "4.0" in low:
            return "Advanced (3.5+)"
    if dupr_min is not None:
        if dupr_min < 2.5:
            return "Beginner (<2.5)"
        if dupr_min < 3.0:
            return "Low Intermediate (2.5–2.99)"
        if dupr_min < 3.5:
            return "Intermediate (3.0–3.49)"
        return "Advanced (3.5+)"
    if skill_raw:
        sr = skill_raw.lower()
        if "beginner" in sr or "newbie" in sr:
            return "Beginner (<2.5)"
        if "advanced" in sr:
            return "Advanced (3.5+)"
        if "intermediate" in sr:
            return "Intermediate (3.0–3.49)"
    return "Open / All Levels / Unspecified"


def classify_format_fields(raw: dict[str, Any]) -> tuple[str, list[str], bool]:
    """Return (primary_format, format_tags, is_coaching_or_drill)."""
    title = str(raw.get("title") or "")
    format_tags_raw = str(raw.get("format_tags") or "").lower()
    title_blob = f"{title} {format_tags_raw}".lower()

    has_king_title = bool(
        re.search(r"\b(?:king\s*(?:of\s*(?:the\s*)?)?court|koc|queen\s*court)\b", title, re.IGNORECASE)
    )
    has_king = bool(
        raw.get("is_king_court") is True
        or has_king_title
        or re.search(r"\b(?:king\s*(?:of\s*(?:the\s*)?)?court|koc|queen\s*court)\b", format_tags_raw)
    )
    has_dupr = bool(
        raw.get("is_dupr_rated") is True
        or re.search(r"\bdupr\b", title_blob)
    )
    has_social_title = bool(
        re.search(r"\b(?:social|open\s*play|casual|mixer|fun\s*play|mega\s+party)\b", title, re.IGNORECASE)
    )
    has_social = bool(raw.get("is_social") is True or has_social_title)

    has_private_coach = bool(
        re.search(
            r"\b(?:1[- ]?(?:to|on|v|vs)[- ]?[1234]|private\s+(?:coach(?:ing)?|session|lesson|class|training)|lady\s+private\s+with\s+coach)\b",
            title,
            re.IGNORECASE,
        )
    )
    has_drill_title = bool(
        re.search(
            r"\b(?:drills?|drilling|ball\s*machine|pusun|group\s+practice)\b",
            title,
            re.IGNORECASE,
        )
    )
    has_coach_title = bool(
        re.search(
            r"\b(?:coach\w*|clinic|lessons?|masterclass|bootcamp|academy|beginner\s+class|group\s+class|class\s+with\s+coach|training\s+lab)\b",
            title,
            re.IGNORECASE,
        )
    )
    has_pass_or_circuit = bool(
        re.search(
            r"\b(?:membership\s+pass|daily\s+(?:afternoon\s+)?(?:pass|membership)|circuit)\b",
            title,
            re.IGNORECASE,
        )
    )
    has_tag_drilling = "drilling" in format_tags_raw
    has_tag_coach_or_drill = ("coaching" in format_tags_raw or "drill" in format_tags_raw)

    has_ladder = bool("ladder" in format_tags_raw or "ladder" in title_blob)
    has_competitive = bool("competitive" in format_tags_raw or "challenge" in format_tags_raw)

    if has_private_coach:
        primary = "Coaching"
    elif has_drill_title:
        primary = "Drilling"
    elif has_coach_title and not has_social_title and not has_king_title:
        primary = "Coaching"
    elif has_king:
        primary = "King Court"
    elif has_dupr:
        primary = "DUPR-Rated"
    elif has_tag_drilling and not has_social and not has_pass_or_circuit:
        primary = "Drilling"
    elif has_tag_coach_or_drill and not has_social and not has_pass_or_circuit:
        primary = "Coaching"
    else:
        primary = "Social"

    tags: list[str] = []
    if has_social or primary == "Social":
        tags.append("Social")
    if has_king:
        tags.append("King Court")
    if has_dupr:
        tags.append("DUPR")
    if has_drill_title or primary == "Drilling" or has_tag_drilling:
        tags.append("Drilling")
    if has_private_coach or has_coach_title or primary == "Coaching":
        tags.append("Coaching")
    if has_ladder:
        tags.append("Ladder")
    if has_competitive:
        tags.append("Competitive")

    is_coaching_or_drill = primary in ("Coaching", "Drilling")
    return primary, tags, is_coaching_or_drill


def normalize_for_dashboard(raw: dict[str, Any], start_date: date, days: int) -> dict[str, Any] | None:
    """Normalize raw or scraped meet dict into compact frontend-friendly record."""
    url = str(raw.get("url") or "").strip()
    code_match = re.search(r"/m/([A-Za-z0-9_-]+)", url)
    meet_code = str(raw.get("meet_code") or (code_match.group(1) if code_match else "")).strip().upper()
    if not meet_code:
        return None

    is_ended = bool(raw.get("is_ended", False))
    is_cancelled = bool(raw.get("is_cancelled", False))
    if is_cancelled:
        return None

    date_iso = str(raw.get("date_iso") or "").strip()
    window_bucket = classify_window_bucket(date_iso, is_ended, is_cancelled, start_date, days)

    title = " ".join(str(raw.get("title") or meet_code).split())
    club = " ".join(str(raw.get("club_name") or "").split()) or "Unspecified Club"
    venue = " ".join(str(raw.get("venue_name") or raw.get("venue") or "").split()) or "Unspecified Venue"
    sub_area = " ".join(str(raw.get("sub_area") or "").split()) or "Unspecified"

    area_region = str(raw.get("area_region") or "").strip()
    if area_region not in REGIONS:
        low_area = area_region.lower()
        area_region = "KL City" if ("kl" in low_area or "kuala lumpur" in low_area) else "Selangor / Klang Valley"

    is_weekend: bool | None = raw.get("is_weekend") if isinstance(raw.get("is_weekend"), bool) else None
    if is_weekend is None and re.match(r"^\d{4}-\d{2}-\d{2}$", date_iso):
        try:
            is_weekend = date.fromisoformat(date_iso).weekday() >= 5
        except ValueError:
            pass
    day_type = "Unknown" if is_weekend is None else ("Weekend" if is_weekend else "Weekday")

    time_str = " ".join(str(raw.get("start_time_str") or "").split())
    start_hour_24 = to_float(raw.get("start_hour_24"))
    if start_hour_24 is None:
        start_hour_24 = parse_start_hour_24(time_str)

    is_peak_raw = raw.get("is_peak")
    if isinstance(is_peak_raw, bool):
        peak_window = "Peak" if is_peak_raw else "Off-Peak"
    elif is_weekend is True:
        peak_window = "Peak"
    elif is_weekend is False:
        peak_window = "Unknown" if start_hour_24 is None else ("Peak" if start_hour_24 >= 18.0 else "Off-Peak")
    else:
        peak_window = "Unknown"

    fee_myr = to_float(raw.get("fee_myr"))
    duration_hours = to_float(raw.get("duration_hours"))
    rate_per_hour_myr = to_float(raw.get("rate_per_hour_myr"))
    if rate_per_hour_myr is None and fee_myr is not None and duration_hours is not None and duration_hours > 0:
        rate_per_hour_myr = round(fee_myr / duration_hours, 2)

    dupr_min = to_float(raw.get("dupr_min"))
    dupr_max = to_float(raw.get("dupr_max"))
    skill_raw = str(raw.get("skill_raw") or "").strip()
    skill_bucket = normalize_skill_bucket(raw.get("skill_bucket"), dupr_min, skill_raw)

    if dupr_min is not None and dupr_max is not None:
        dupr_range = f"{dupr_min:g}–{dupr_max:g}"
    elif dupr_min is not None:
        dupr_range = f"{dupr_min:g}+"
    elif dupr_max is not None:
        dupr_range = f"≤{dupr_max:g}"
    else:
        dupr_range = ""

    primary_format, format_tags, is_coaching_or_drill = classify_format_fields(raw)

    raw_max_players = raw.get("max_players")
    max_players: int | None = (
        int(raw_max_players)
        if isinstance(raw_max_players, (int, float))
        and not isinstance(raw_max_players, bool)
        and int(raw_max_players) > 0
        else None
    )
    raw_court_count = raw.get("court_count")
    court_count: int | None = (
        int(raw_court_count)
        if isinstance(raw_court_count, (int, float))
        and not isinstance(raw_court_count, bool)
        and int(raw_court_count) > 0
        else None
    )
    pax_per_court = to_float(raw.get("pax_per_court"))
    pax_per_court_source = (
        str(raw.get("pax_per_court_source")).strip()
        if raw.get("pax_per_court_source")
        else None
    )
    is_singles = (
        bool(raw.get("is_singles"))
        if isinstance(raw.get("is_singles"), bool)
        else bool(re.search(r"\bsingles?\b", title, re.IGNORECASE))
    )

    if pax_per_court is None:
        fallback_density = extract_court_density(title, "", max_players, None)
        pax_per_court = fallback_density["pax_per_court"]
        if court_count is None:
            court_count = fallback_density["court_count"]
        if pax_per_court_source is None:
            pax_per_court_source = fallback_density["pax_per_court_source"]
        is_singles = fallback_density["is_singles"]

    play_time_ratio: float | None = None
    effective_play_hours: float | None = None
    effective_rate_per_hour_myr: float | None = None

    if primary_format in ("Social", "King Court", "DUPR-Rated") and pax_per_court is not None and pax_per_court > 0:
        active_slots = 2.0 if is_singles else 4.0
        play_time_ratio = round(min(1.0, active_slots / pax_per_court), 4)
        if duration_hours is not None and duration_hours > 0:
            effective_play_hours = round(duration_hours * play_time_ratio, 2)
            if fee_myr is not None and effective_play_hours > 0:
                effective_rate_per_hour_myr = round(fee_myr / effective_play_hours, 2)

    return {
        "code": meet_code,
        "title": title,
        "club": club,
        "date": date_iso,
        "day_type": day_type,
        "time": time_str,
        "start_hour_24": round(start_hour_24, 2) if start_hour_24 is not None else None,
        "peak_window": peak_window,
        "hours": round(duration_hours, 2) if duration_hours is not None else None,
        "is_ended": is_ended,
        "window_bucket": window_bucket,
        "region": area_region,
        "sub_area": sub_area,
        "venue": venue,
        "fee_myr": round(fee_myr, 2) if fee_myr is not None else None,
        "rate_per_hour_myr": round(rate_per_hour_myr, 2) if rate_per_hour_myr is not None else None,
        "dupr": dupr_range,
        "skill_bucket": skill_bucket,
        "primary_format": primary_format,
        "format_tags": format_tags,
        "is_coaching_or_drill": is_coaching_or_drill,
        "max_players": max_players,
        "court_count": court_count,
        "pax_per_court": round(pax_per_court, 1) if pax_per_court is not None else None,
        "pax_per_court_source": pax_per_court_source,
        "is_singles": is_singles,
        "play_time_ratio": play_time_ratio,
        "effective_play_hours": effective_play_hours,
        "effective_rate_per_hour_myr": effective_rate_per_hour_myr,
    }


def compute_window_summary(records: list[dict[str, Any]], label: str) -> dict[str, Any]:
    kl_records = [r for r in records if r["region"] == "KL City"]
    sel_records = [r for r in records if r["region"] == "Selangor / Klang Valley"]
    non_coaching = [r for r in records if not r["is_coaching_or_drill"]]
    return {
        "label": label,
        "record_count": len(records),
        "overall": compute_metric_pair(records),
        "non_coaching_open_play": compute_metric_pair(non_coaching),
        "duration_hours_stats": compute_numeric_stats(len(records), [r["hours"] for r in records]),
        "by_region": {
            "KL City": compute_metric_pair(kl_records),
            "Selangor / Klang Valley": compute_metric_pair(sel_records),
        },
    }


def collect_live_meets(start_date: date, days: int, max_workers: int, delay: float) -> list[dict[str, Any]]:
    """Discover Greater KL clubs from public Reclub hubs and fetch/parse active + benchmark meets."""
    fetcher = PoliteFetcher(delay_sec=delay, timeout_sec=15.0, retries=1)

    visited_hubs: set[str] = set()
    pending_hubs: list[str] = list(SEED_HUB_URLS)
    club_urls: set[str] = set()

    # Pass 1: Seed hubs + discover child district hubs
    seed_batch = [u for u in pending_hubs if u not in visited_hubs]
    visited_hubs.update(seed_batch)
    discovered_children: set[str] = set()

    print(f"Fetching {len(seed_batch)} seed Reclub KL/Selangor hubs...", flush=True)
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        fut_map = {pool.submit(fetcher.fetch, u): u for u in seed_batch}
        for fut in as_completed(fut_map):
            u = fut_map[fut]
            html_txt, _st, _err = fut.result()
            if html_txt:
                c_found, ch_found = harvest_hub_page(html_txt, u)
                club_urls.update(c_found)
                discovered_children.update(ch_found)

    child_batch = sorted(u for u in discovered_children if u not in visited_hubs)
    if child_batch:
        visited_hubs.update(child_batch)
        print(f"Fetching {len(child_batch)} discovered child district hubs...", flush=True)
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            fut_map = {pool.submit(fetcher.fetch, u): u for u in child_batch}
            for fut in as_completed(fut_map):
                u = fut_map[fut]
                html_txt, _st, _err = fut.result()
                if html_txt:
                    c_found, _ = harvest_hub_page(html_txt, u)
                    club_urls.update(c_found)

    sorted_clubs = sorted(club_urls)
    print(f"Discovered {len(sorted_clubs)} unique Greater KL/Selangor pickleball clubs.", flush=True)
    if not sorted_clubs:
        return []

    # Pass 2: Harvest /m/ meet URLs from club pages
    meet_urls: dict[str, str] = {}
    club_errors = 0
    done_clubs = 0
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        fut_map = {pool.submit(fetcher.fetch, cu): cu for cu in sorted_clubs}
        for fut in as_completed(fut_map):
            done_clubs += 1
            html_txt, _st, err = fut.result()
            if err or not html_txt:
                club_errors += 1
            else:
                for m_u in harvest_club_meets(html_txt):
                    norm = normalize_meet_url(m_u)
                    if norm:
                        meet_urls.setdefault(norm[0], norm[1])
            if done_clubs % 150 == 0 or done_clubs == len(sorted_clubs):
                print(
                    f"  Clubs scanned: {done_clubs}/{len(sorted_clubs)} (unique meets: {len(meet_urls)}, errors: {club_errors})",
                    flush=True,
                )

    print(f"Total unique candidate meet URLs to fetch: {len(meet_urls)}", flush=True)
    if not meet_urls:
        return []

    # Pass 3: Fetch and parse each meet page
    records_by_code: dict[str, dict[str, Any]] = {}
    excluded_counts: Counter[str] = Counter()
    done_meets = 0
    total_meets = len(meet_urls)

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        fut_map = {
            pool.submit(fetcher.fetch, c_url): (c_url, code)
            for c_url, code in sorted(meet_urls.items())
        }
        for fut in as_completed(fut_map):
            done_meets += 1
            c_url, code = fut_map[fut]
            html_txt, _st, err = fut.result()
            if err or not html_txt:
                excluded_counts["fetch_error"] += 1
            else:
                rec, excl_reason = parse_meet_page(html_txt, c_url, code, start_date, days)
                if rec is None:
                    excluded_counts[excl_reason or "excluded"] += 1
                else:
                    records_by_code[code] = rec
            if done_meets % 150 == 0 or done_meets == total_meets:
                print(f"  Meets processed: {done_meets}/{total_meets} (kept KL: {len(records_by_code)})", flush=True)

    print(f"Live exclusions summary: {dict(excluded_counts)}", flush=True)
    return list(records_by_code.values())


def build_market_insights_payload(
    raw_records: list[dict[str, Any]],
    start_date: date,
    days: int,
    source_mode: str,
) -> dict[str, Any]:
    """Deduplicate, sort, classify, and summarize records into market_insights_data.json payload."""
    seen_codes: set[str] = set()
    meets: list[dict[str, Any]] = []

    for raw in raw_records:
        if not isinstance(raw, dict):
            continue
        norm = normalize_for_dashboard(raw, start_date, days)
        if norm is None:
            continue
        code = norm["code"]
        if code in seen_codes:
            continue
        seen_codes.add(code)
        meets.append(norm)

    bucket_order = {
        "target_4day": 0,
        "benchmark_upcoming": 1,
        "benchmark_recent": 2,
        "undated": 3,
    }
    meets.sort(
        key=lambda r: (
            bucket_order.get(r["window_bucket"], 9),
            r["date"] or "9999-99-99",
            r["start_hour_24"] if r["start_hour_24"] is not None else 99.0,
            r["code"],
        )
    )

    primary = [m for m in meets if m["window_bucket"] == "target_4day"]
    benchmark = [m for m in meets if m["window_bucket"] in {"benchmark_upcoming", "benchmark_recent"}]
    bench_upcoming = [m for m in meets if m["window_bucket"] == "benchmark_upcoming"]
    bench_recent = [m for m in meets if m["window_bucket"] == "benchmark_recent"]
    undated = [m for m in meets if m["window_bucket"] == "undated"]

    end_date = start_date + timedelta(days=days - 1)
    window_label = f"{start_date.strftime('%a %b')} {start_date.day} – {end_date.strftime('%a %b')} {end_date.day}, {end_date.year}"

    now_utc = datetime.now(timezone.utc)
    now_myt = now_utc.astimezone(MYT)

    return {
        "meta": {
            "schema_version": "1.1.0",
            "generated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "generated_at_myt": now_myt.strftime("%Y-%m-%d %H:%M MYT"),
            "source_mode": source_mode,
            "primary_window": {
                "start_date": start_date.isoformat(),
                "end_date": end_date.isoformat(),
                "days": days,
                "label": window_label,
            },
            "coverage_note": (
                "Public Reclub web SSR & club activity listings for Greater KL / Klang Valley "
                "(excludes private/invite-only mobile-app meets and non-KL regions)."
            ),
            "counts": {
                "total_meets": len(meets),
                "target_4day": len(primary),
                "benchmark": len(benchmark),
                "benchmark_upcoming": len(bench_upcoming),
                "benchmark_recent": len(bench_recent),
                "undated": len(undated),
                "kl_city": sum(1 for m in meets if m["region"] == "KL City"),
                "selangor": sum(1 for m in meets if m["region"] == "Selangor / Klang Valley"),
                "priced_meets": sum(1 for m in meets if m["fee_myr"] is not None),
            },
        },
        "summary": {
            "target_4day": compute_window_summary(primary, f"Primary {days}-Day Window ({window_label})"),
            "benchmark": compute_window_summary(benchmark, "Benchmark Pool (Upcoming + Recent KL Meets)"),
            "all_collected": compute_window_summary(meets, "All Collected Greater KL Meets"),
        },
        "meets": meets,
    }


def write_json_atomic(payload: dict[str, Any], out_path: Path) -> int:
    """Write compact UTF-8 JSON atomically and return file size in bytes."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    tmp_path.write_text(encoded, encoding="utf-8")
    tmp_path.replace(out_path)
    return out_path.stat().st_size


def enrich_raw_records_live(
    raw_records: list[dict[str, Any]],
    max_workers: int,
    delay: float,
) -> tuple[int, int]:
    """Fetch each meet's Reclub SSR payload concurrently to enrich pax/court & capacity fields."""
    fetcher = PoliteFetcher(delay_sec=delay, timeout_sec=15.0, retries=1)
    targets: list[tuple[int, str, str]] = []
    for idx, rec in enumerate(raw_records):
        if not isinstance(rec, dict):
            continue
        url = str(rec.get("url") or "").strip()
        code = str(rec.get("meet_code") or "").strip().upper()
        if not url and code:
            url = f"https://reclub.co/m/{code}"
        if url and code:
            targets.append((idx, code, url))

    total = len(targets)
    print(f"Enriching {total} raw meets from Reclub SSR (workers={max_workers}, delay={delay}s)...", flush=True)

    def _fetch_density(item: tuple[int, str, str]) -> tuple[int, dict[str, Any] | None]:
        idx, _code, url = item
        rec = raw_records[idx]
        html_txt, _st, _err = fetcher.fetch(url)
        if not html_txt:
            return idx, None
        parser = ReclubHTMLInspector()
        try:
            parser.feed(html_txt)
            parser.close()
        except Exception:
            return idx, None

        title = str(rec.get("title") or "")
        notes = ""
        num_players: Any = None
        match_config: Any = None

        if parser.nuxt_data_raw:
            root = decode_nuxt_payload(parser.nuxt_data_raw)
            data = root.get("data") if isinstance(root, dict) else None
            if isinstance(data, dict):
                for k, v in data.items():
                    if k.startswith("meet-") and isinstance(v, dict) and isinstance(v.get("meet"), dict):
                        m = v["meet"]
                        title = " ".join(str(m.get("name") or title).split())
                        notes = str(m.get("notes") or "")
                        num_players = m.get("numPlayers")
                        match_config = m.get("matchConfig")
                        break
        if not notes:
            notes = parser.get_clean_text()

        return idx, extract_court_density(title, notes, num_players, match_config)

    ok = 0
    err = 0
    done = 0
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = [pool.submit(_fetch_density, t) for t in targets]
        for fut in as_completed(futs):
            done += 1
            idx, density = fut.result()
            if density is not None:
                raw_records[idx].update(density)
                ok += 1
            else:
                err += 1
            if done % 150 == 0 or done == total:
                print(f"  Enriched {done}/{total} meets (ok={ok}, missed={err})", flush=True)

    return ok, err


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Refresh Greater KL / Klang Valley Reclub pickleball market_insights_data.json."
    )
    p.add_argument(
        "--from-raw",
        default=None,
        help="Offline mode: read an existing kl_meets_raw.json instead of crawling Reclub live.",
    )
    p.add_argument(
        "--enrich-raw",
        action="store_true",
        help="With --from-raw, re-fetch Reclub SSR pages to enrich max_players/court_count/pax_per_court and save back to --from-raw.",
    )
    p.add_argument(
        "--start-date",
        default=None,
        help="Primary window start date YYYY-MM-DD (default: today in MYT UTC+8).",
    )
    p.add_argument(
        "--days",
        type=int,
        default=4,
        help="Number of days in primary window (default: 4).",
    )
    p.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent.parent / "market_insights_data.json"),
        help="Output JSON path (default: <repo_root>/market_insights_data.json).",
    )
    p.add_argument(
        "--max-workers",
        type=int,
        default=8,
        help="Concurrent HTTP worker threads for live crawl (default: 8).",
    )
    p.add_argument(
        "--delay",
        type=float,
        default=0.15,
        help="Polite delay in seconds per HTTP request (default: 0.15).",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.days < 1:
        print("Error: --days must be >= 1", file=sys.stderr)
        return 2

    start_date = (
        date.fromisoformat(args.start_date)
        if args.start_date
        else datetime.now(MYT).date()
    )
    out_path = Path(args.out)

    if args.from_raw:
        raw_path = Path(args.from_raw)
        if not raw_path.exists():
            print(f"Error: --from-raw file not found: {raw_path}", file=sys.stderr)
            return 2
        with raw_path.open("r", encoding="utf-8") as f:
            raw_obj = json.load(f)
        if isinstance(raw_obj, list):
            raw_records = raw_obj
        elif isinstance(raw_obj, dict):
            raw_records = raw_obj.get("meets") or raw_obj.get("records") or raw_obj.get("data") or []
        else:
            print(f"Error: unsupported JSON root in {raw_path}", file=sys.stderr)
            return 2
        if args.enrich_raw:
            ok_cnt, err_cnt = enrich_raw_records_live(raw_records, args.max_workers, args.delay)
            if ok_cnt > 0:
                write_json_atomic(raw_obj, raw_path)
                print(f"Saved enriched raw dataset to {raw_path} (ok={ok_cnt}, missed={err_cnt})", flush=True)
            source_mode = "raw_enriched"
        else:
            source_mode = "raw"
    else:
        raw_records = collect_live_meets(start_date, args.days, args.max_workers, args.delay)
        if len(raw_records) < 20:
            print(
                f"Safety guardrail triggered: only {len(raw_records)} Greater KL meets collected (< 20). "
                f"Aborting without overwriting {out_path}.",
                file=sys.stderr,
            )
            return 1
        source_mode = "live"

    payload = build_market_insights_payload(raw_records, start_date, args.days, source_mode)
    size_bytes = write_json_atomic(payload, out_path)
    counts = payload["meta"]["counts"]
    p_fee = payload["summary"]["target_4day"]["overall"]["fee_myr"]
    p_rate = payload["summary"]["target_4day"]["overall"]["rate_per_hour_myr"]
    b_fee = payload["summary"]["benchmark"]["overall"]["fee_myr"]
    b_rate = payload["summary"]["benchmark"]["overall"]["rate_per_hour_myr"]

    print(
        f"Wrote {out_path} ({size_bytes / 1024:.2f} KiB / {size_bytes / 1000:.2f} kB) "
        f"[mode={source_mode}, window={payload['meta']['primary_window']['start_date']}..{payload['meta']['primary_window']['end_date']}]"
    )
    print(f"Counts: {json.dumps(counts, ensure_ascii=False)}")
    print(
        f"Primary target_4day: median MYR {p_fee['median']:.2f}/sess ({p_rate['median']:.2f}/hr), "
        f"P25-P75 {p_fee['p25']:.2f}-{p_fee['p75']:.2f} / {p_rate['p25']:.2f}-{p_rate['p75']:.2f}"
    )
    print(
        f"Benchmark pool:      median MYR {b_fee['median']:.2f}/sess ({b_rate['median']:.2f}/hr), "
        f"P25-P75 {b_fee['p25']:.2f}-{b_fee['p75']:.2f} / {b_rate['p25']:.2f}-{b_rate['p75']:.2f}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

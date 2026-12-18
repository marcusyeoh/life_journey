#!/usr/bin/env python3
"""Weekly Greater KL / Klang Valley Reclub Club Discovery Script.

Crawls Reclub Malaysia KL & Selangor community hubs and their child district hubs
(stdlib-only), harvests newly active club URLs, upserts them into the `clubs`
table of `reclub_kl.db`, and logs a `weekly_discovery` row in `scrape_runs`.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import re
import sys
from urllib.parse import urljoin

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from collect_reclub_kl import (  # noqa: E402
    PoliteFetcher,
    decode_nuxt_payload,
    harvest_reclub_links,
    normalize_club_url,
)
from db_store import (  # noqa: E402
    configure_console_utf8,
    extract_club_slug,
    finish_run,
    init_db,
    now_utc_iso,
    start_run,
    today_myt_iso,
)

DEFAULT_COMMUNITY_HUBS = [
    "https://reclub.co/communities/my/kuala-lumpur",
    "https://reclub.co/communities/my/selangor",
    "https://reclub.co/communities/my/wilayah-persekutuan-kuala-lumpur/kuala-lumpur",
]


def harvest_child_hubs(html_text: str, base_url: str) -> set[str]:
    """Extract child KL/Selangor community hub URLs from HTML and __NUXT_DATA__."""
    hubs: set[str] = set()
    for m in re.finditer(
        r"(?:https?://(?:www\.)?reclub\.co)?(/communities/my/(?:selangor|kuala-lumpur|wilayah-persekutuan-kuala-lumpur)[A-Za-z0-9_/-]*)",
        html_text,
        re.IGNORECASE,
    ):
        hubs.add(urljoin(base_url, m.group(1).rstrip("/")))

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
                page = val.get("page") if isinstance(val.get("page"), dict) else val
                children = page.get("children") if isinstance(page, dict) else None
                if isinstance(children, list):
                    for ch in children:
                        if isinstance(ch, dict):
                            slug = ch.get("slug") or ch.get("path") or ch.get("url")
                            if isinstance(slug, str) and "communities/my/" in slug:
                                hubs.add(urljoin(base_url, slug.rstrip("/")))
                            elif isinstance(slug, str) and slug.startswith("/"):
                                hubs.add(urljoin(base_url, slug.rstrip("/")))
    return hubs


def discover_clubs(
    db_path: Path,
    max_hubs: int = 0,
    delay: float = 0.3,
    max_workers: int = 4,
) -> dict[str, int]:
    """Crawl KL/Selangor community hubs and upsert discovered clubs into SQLite."""
    conn = init_db(db_path)
    snapshot_date = today_myt_iso()
    run_id = start_run(conn, "weekly_discovery", snapshot_date)
    fetcher = PoliteFetcher(delay_sec=delay, timeout_sec=15.0, retries=1)

    seen_hubs: set[str] = set()
    hub_queue: list[str] = list(DEFAULT_COMMUNITY_HUBS)
    discovered_clubs: set[str] = set()
    fetch_errors = 0

    try:
        # First pass on root hubs to expand child district hubs
        for root_hub in list(hub_queue):
            seen_hubs.add(root_hub)
            html_txt, _st, err = fetcher.fetch(root_hub)
            if err or not html_txt:
                fetch_errors += 1
                continue
            _m, clubs = harvest_reclub_links(html_txt, root_hub)
            discovered_clubs.update(clubs)
            for child in sorted(harvest_child_hubs(html_txt, root_hub)):
                if child not in seen_hubs:
                    seen_hubs.add(child)
                    hub_queue.append(child)

        remaining_hubs = [h for h in hub_queue if h not in DEFAULT_COMMUNITY_HUBS]
        if max_hubs and max_hubs > 0:
            remaining_hubs = remaining_hubs[: max(0, max_hubs - len(DEFAULT_COMMUNITY_HUBS))]

        if remaining_hubs:
            print(f"Scanning {len(remaining_hubs)} child district hubs...", flush=True)
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                fut_map = {pool.submit(fetcher.fetch, h): h for h in remaining_hubs}
                for fut in as_completed(fut_map):
                    h = fut_map[fut]
                    html_txt, _st, err = fut.result()
                    if err or not html_txt:
                        fetch_errors += 1
                    else:
                        _m, clubs = harvest_reclub_links(html_txt, h)
                        discovered_clubs.update(clubs)

        now_iso = now_utc_iso()
        new_clubs = 0
        total_upserted = 0
        for cu in sorted(discovered_clubs):
            norm = normalize_club_url(cu)
            if not norm:
                continue
            slug = extract_club_slug(norm)
            if not slug:
                continue
            canonical_url = f"https://reclub.co/clubs/@{slug}"
            exists = conn.execute(
                "SELECT 1 FROM clubs WHERE club_slug = ?", (slug,)
            ).fetchone()
            if not exists:
                new_clubs += 1
            conn.execute(
                """
                INSERT INTO clubs (club_slug, club_url, is_active, discovered_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(club_slug) DO UPDATE SET
                    club_url = excluded.club_url,
                    is_active = 1
                """,
                (slug, canonical_url, now_iso),
            )
            total_upserted += 1

        conn.commit()
        hubs_scanned = len(DEFAULT_COMMUNITY_HUBS) + len(remaining_hubs)
        finish_run(
            conn,
            run_id,
            clubs_scanned=hubs_scanned,
            meets_fetched=0,
            meets_upserted=total_upserted,
            snapshots_written=0,
            fetch_errors=fetch_errors,
            status="ok" if total_upserted > 0 or fetch_errors == 0 else "partial",
            notes=json.dumps({"hubs_scanned": hubs_scanned, "new_clubs": new_clubs}),
        )
        return {
            "hubs_scanned": hubs_scanned,
            "clubs_found": total_upserted,
            "new_clubs": new_clubs,
            "fetch_errors": fetch_errors,
        }
    except Exception as exc:
        finish_run(conn, run_id, status="failed", notes=str(exc)[:500])
        raise
    finally:
        conn.close()


def main(argv: list[str] | None = None) -> int:
    configure_console_utf8()
    p = argparse.ArgumentParser(description="Discover Greater KL / Selangor pickleball clubs on Reclub.")
    p.add_argument("--db", default="reclub_kl_intel/data/reclub_kl.db", help="Path to SQLite DB")
    p.add_argument("--max-hubs", type=int, default=0, help="Cap total community hubs crawled (0 = all)")
    p.add_argument("--delay", type=float, default=0.3, help="Polite delay between HTTP calls (sec)")
    p.add_argument("--max-workers", type=int, default=4, help="Concurrent HTTP workers")
    args = p.parse_args(argv)

    res = discover_clubs(
        Path(args.db),
        max_hubs=args.max_hubs,
        delay=args.delay,
        max_workers=args.max_workers,
    )
    print(f"Club discovery complete: {json.dumps(res)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

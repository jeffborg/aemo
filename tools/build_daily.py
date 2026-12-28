"""Boil AEMO's large next-day files down to small ones the site can load, a day at a time, in web/data.

    python3 -m tools.build_daily

Only days that are missing are fetched, and days older than the site shows are removed.
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from tools.build_constraints import fetch, table_rows

WEB = Path(__file__).resolve().parent.parent / "web"
CURRENT = "https://nemweb.com.au/Reports/Current/"
KEEP_DAYS = 28
INTERVALS = 288
WORST_UNITS = 10


def interval_index(day: str, settlement: str) -> int:
    """Position in the trading day, which runs from 04:05 to 04:00 the next day."""
    start = datetime.strptime(day, "%Y%m%d") + timedelta(hours=4)
    return round((datetime.strptime(settlement, "%Y/%m/%d %H:%M:%S") - start) / timedelta(minutes=5)) - 1


def read_targets(day: str, dispatch: bytes) -> dict[str, dict[int, tuple[float, float]]]:
    """{unit: {interval: (MW at the start, target MW for the end)}}, as physically dispatched."""
    units: dict[str, dict[int, tuple[float, float]]] = defaultdict(dict)
    for row in table_rows(dispatch, "DISPATCH,UNIT_SOLUTION"):
        index = interval_index(day, row["SETTLEMENTDATE"])
        # During an intervention, run 1 is what was dispatched and run 0 only sets prices
        if row["INTERVENTION"] == "1" or index not in units[row["DUID"]]:
            units[row["DUID"]][index] = (float(row["INITIALMW"] or 0), float(row["TOTALCLEARED"] or 0))
    return units


def dispatch_errors(targets: dict, units: dict) -> dict:
    """Target less actual output, in MW, so positive means a generator fell short.

    A target is for the end of its interval, which is the start of the next one. That leaves the
    day's last interval, and any before a gap, without an answer: those are null.
    """
    series: dict[str, list] = {}
    misses: dict[str, list] = defaultdict(list)
    for duid, intervals in targets.items():
        if duid not in units:
            continue
        fuel, region = units[duid][:2]
        totals = series.setdefault(f"{region}|{fuel}", [None] * INTERVALS)
        worst = None
        for index, (_, target) in intervals.items():
            if index + 1 not in intervals or not 0 <= index < INTERVALS:
                continue
            actual = intervals[index + 1][0]
            totals[index] = (totals[index] or 0) + target - actual
            if worst is None or abs(target - actual) > abs(worst[1] - worst[2]):
                worst = (index, target, actual)
        if worst:
            misses[region].append([duid, worst[0], round(worst[1]), round(worst[2])])
    for region, found in misses.items():
        found.sort(key=lambda miss: -abs(miss[2] - miss[3]))
        misses[region] = found[:WORST_UNITS]
    return {
        "series": {key: [None if value is None else round(value) for value in values] for key, values in sorted(series.items())},
        "misses": dict(sorted(misses.items())),
    }


def published(folder: str) -> dict[str, str]:
    """{day: link} for the zips in a folder. A later reissue wins."""
    listing = fetch(f"{CURRENT}{folder}/").decode("utf-8", "replace")
    links = re.findall(r'HREF="([^"]+_(\d{8})_\d+\.zip)"', listing, re.I)
    return {day: f"https://nemweb.com.au{link}" for link, day in sorted(links)}


def build_errors(day: str, links: dict[str, dict[str, str]], units: dict) -> dict:
    return dispatch_errors(read_targets(day, fetch(links["Next_Day_Dispatch"][day])), units)


# What to make, and the folders each needs
REPORTS = {"errors": (build_errors, ["Next_Day_Dispatch"])}


def update(output: Path) -> None:
    units = json.loads((WEB / "units.json").read_text())
    links = {folder: published(folder) for folder in {folder for _, folders in REPORTS.values() for folder in folders}}
    index = {}
    for name, (build, folders) in REPORTS.items():
        days = sorted(set.intersection(*(set(links[folder]) for folder in folders)))[-KEEP_DAYS:]
        if not days:
            raise SystemExit(f"No {name} files found; has the listing changed?")
        (output / name).mkdir(parents=True, exist_ok=True)
        for day in days:
            path = output / name / f"{day}.json"
            if not path.exists():
                path.write_text(json.dumps(build(day, links, units), separators=(",", ":")) + "\n")
                print(f"Wrote {path.name} for {name}, {path.stat().st_size // 1024} KB", flush=True)
        for path in (output / name).glob("*.json"):
            if path.stem not in days:
                path.unlink()
        index[name] = days
    (output / "days.json").write_text(json.dumps(index, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    update(WEB / "data")

"""Boil AEMO's large next-day files down to small ones the site can load, a day at a time, in web/data.

    python3 -m tools.build_daily

Only days that are missing are fetched, and days older than the site shows are removed.
"""

from __future__ import annotations

import json
import re
import urllib.error
from bisect import bisect_right
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from tools.build_constraints import ARCHIVE, fetch, table_rows

WEB = Path(__file__).resolve().parent.parent / "web"
CURRENT = "https://nemweb.com.au/Reports/Current/"
KEEP_DAYS = 28
INTERVALS = 288
WORST_UNITS = 10
# Bids are grouped below, between and above these prices, in $/MWh
PRICE_STEPS = [0, 50, 100, 300, 5000]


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


def read_loss_factors(day: str, registrations: bytes) -> dict[str, tuple[str, float]]:
    """{generator: (region, loss factor)}. Bids are priced at the generator, so dividing by this gives the regional price."""
    date = f"{day[:4]}/{day[4:6]}/{day[6:]}"
    return {
        row["DUID"]: (row["REGIONID"], round(float(row["MINIMUM_ENERGY_PRICE"]) / -1000, 6))
        for row in table_rows(registrations, "PARTICIPANT_REGISTRATION,DUDETAILSUMMARY")
        if row["START_DATE"][:10] <= date < row["END_DATE"][:10]
        and row["DISPATCHTYPE"] in ("GENERATOR", "BIDIRECTIONAL")
        and float(row["MINIMUM_ENERGY_PRICE"] or 0) < 0
    }


def bid_stack(day: str, dispatch: bytes, bids: bytes, factors: dict) -> dict[str, list]:
    """{region: MW on offer in each price group, for each interval}, using the bid in force at the time.

    A unit can only offer what it had available, so its dearest bands are cut back to that.
    """
    in_force: dict[tuple, set] = defaultdict(set)
    for row in table_rows(dispatch, "DISPATCH,OFFERTRK"):
        if row["BIDTYPE"] == "ENERGY" and row["DUID"] in factors:
            in_force[row["DUID"], row["BIDOFFERDATE"]].add(interval_index(day, row["SETTLEMENTDATE"]))
    available = {
        (row["DUID"], interval_index(day, row["SETTLEMENTDATE"])): float(row["AVAILABILITY"] or 0)
        for row in table_rows(dispatch, "DISPATCH,UNIT_SOLUTION")
    }

    groups = {}  # the price group of each of a bid's 10 bands
    stack: dict[str, list] = {}
    seen = set()
    # The prices come before the quantities in the file
    for row in table_rows(bids, "BIDS,"):
        key = (row["DUID"], row.get("OFFERDATE") or row.get("OFFERDATETIME"))
        if row["DIRECTION"] != "GEN" or key not in in_force:
            continue
        region, factor = factors[row["DUID"]]
        if "PRICEBAND1" in row:
            groups[key] = [bisect_right(PRICE_STEPS, round(float(row[f"PRICEBAND{band}"]) / factor, 2)) for band in range(1, 11)]
            continue
        amounts = [float(row[f"BANDAVAIL{band}"] or 0) for band in range(1, 11)]
        for index in range(int(row["PERIODID"]) - 1, int(row["PERIODIDTO"])):
            if index not in in_force[key] or key not in groups or (key[0], index) in seen:
                continue
            seen.add((key[0], index))
            totals = stack.setdefault(region, [[0.0] * INTERVALS for _ in range(len(PRICE_STEPS) + 1)])
            room = min(float(row["MAXAVAIL"] or 0), available.get((key[0], index), 0))
            for group, amount in zip(groups[key], amounts):
                offered = min(amount, room)
                totals[group][index] += offered
                room -= offered
    return {region: [[round(value) for value in group] for group in totals] for region, totals in sorted(stack.items())}


def read_prices(day: str, prices: bytes) -> dict[str, list]:
    """{region: energy price for each interval}"""
    found: dict[str, list] = {}
    for row in table_rows(prices, "DREGION,"):
        if row["INTERVENTION"] == "0":
            found.setdefault(row["REGIONID"], [None] * INTERVALS)[interval_index(day, row["SETTLEMENTDATE"])] = round(float(row["RRP"]), 2)
    return dict(sorted(found.items()))


def read_demand(day: str, prices: bytes) -> dict[str, dict[str, list]]:
    """{"demand" or "output": {region: MW for each interval}}. Output is what the region's own generators were to supply."""
    found: dict[str, dict[str, list]] = {"demand": {}, "output": {}}
    for row in table_rows(prices, "DREGION,"):
        if row["INTERVENTION"] == "0":
            for name, column in (("demand", "TOTALDEMAND"), ("output", "DISPATCHABLEGENERATION")):
                found[name].setdefault(row["REGIONID"], [None] * INTERVALS)[interval_index(day, row["SETTLEMENTDATE"])] = round(float(row[column]))
    return {name: dict(sorted(regions.items())) for name, regions in found.items()}


def published(folder: str) -> dict[str, str]:
    """{day: link} for the zips in a folder. A later reissue wins."""
    listing = fetch(f"{CURRENT}{folder}/").decode("utf-8", "replace")
    links = re.findall(r'HREF="([^"]+_(\d{8})(?:0000)?_\d+\.zip)"', listing, re.I)
    return {day: f"https://nemweb.com.au{link}" for link, day in sorted(links)}


def build_errors(day: str, links: dict[str, dict[str, str]], units: dict) -> dict:
    return dispatch_errors(read_targets(day, fetch(links["Next_Day_Dispatch"][day])), units)


def fetch_registrations() -> bytes:
    """The latest monthly list of registered units, which comes out a week or so into the next month."""
    month = datetime.now().replace(day=1)
    for _ in range(4):
        month = (month - timedelta(days=1)).replace(day=1)
        folder = f"{ARCHIVE}{month:%Y}/MMSDM_{month:%Y_%m}/MMSDM_Historical_Data_SQLLoader/DATA/"
        try:
            return fetch(f"{folder}PUBLIC_ARCHIVE%23DUDETAILSUMMARY%23FILE01%23{month:%Y%m}010000.zip")
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
    raise SystemExit("No recent list of registered units found")


def build_bids(day: str, links: dict[str, dict[str, str]], units: dict) -> dict:
    factors = read_loss_factors(day, fetch_registrations())
    dispatch, bids, prices = (fetch(links[folder][day]) for folder in ("Next_Day_Dispatch", "Next_Day_Offer_Energy_SPARSE", "Public_Prices"))
    return {"steps": PRICE_STEPS, "bands": bid_stack(day, dispatch, bids, factors), "price": read_prices(day, prices)}


def build_demand(day: str, links: dict[str, dict[str, str]], units: dict) -> dict:
    return read_demand(day, fetch(links["Public_Prices"][day]))


# What to make, and the folders each needs
REPORTS = {
    "errors": (build_errors, ["Next_Day_Dispatch"]),
    "bids": (build_bids, ["Next_Day_Dispatch", "Next_Day_Offer_Energy_SPARSE", "Public_Prices"]),
    "demand": (build_demand, ["Public_Prices"]),
}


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

"""Rebuild web/constraints.json (constraint ID -> description, what it affects and limit type) from AEMO's archives.

AEMO has several hundred thousand constraints on file, so this keeps the ones that have limited dispatch
on a sample of days from the last year. Those already in the file stay. Run occasionally to pick up new ones:

    python3 tools/build_constraints.py
"""

from __future__ import annotations

import csv
import io
import json
import re
import time
import urllib.error
import urllib.request
import zipfile
from datetime import date
from pathlib import Path

DISPATCH = "https://nemweb.com.au/Reports/Archive/DispatchIS_Reports/"
ARCHIVE = "https://nemweb.com.au/Data_Archive/Wholesale_Electricity/MMSDM/"
FIRST_YEAR = 2016
OUTPUT = Path(__file__).resolve().parent.parent / "web" / "constraints.json"

# Too new for the monthly archive, whose wording replaces these once it has them. Worded from their codes and
# https://nemweb.com.au/Reports/Current/Weekly_Constraint_Reports/, which only says what changed.
NOT_AEMO = "[Note: not AEMO's wording. Worked out from its code and AEMO's weekly constraint report]"
RECENT = {
    "N>NIL_94P_94K": [f"Out= Nil, avoid O/L Manildra to Molong (94P) 132kV line on trip of Parkes to Wellington (94K) line {NOT_AEMO}", "NSW Generation", "Thermal"],
    "N>NIL_94K1_94P": [f"Out= Nil, avoid O/L Suntop Tee to Wellington (94K/1) on trip of Manildra to Molong (94P) 132kV line {NOT_AEMO}", "NSW Generation", "Thermal"],
    "N>>NIL_51_060": [f"Out= Nil, avoid O/L Wagga to Lower Tumut (51) 330kV line on trip of Jindera to Wodonga (060) line {NOT_AEMO}", "NSW Generation + Interconnectors", "Thermal"],
}


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    for pause in (30, 60, 120, 0):
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            # 403 is how nemweb throttles bursts
            if error.code != 403 or not pause:
                raise
            time.sleep(pause)


def table_rows(data: bytes, name: str):
    """Rows of one table, given as "DISPATCH,CONSTRAINT", in a zipped AEMO CSV."""
    archive = zipfile.ZipFile(io.BytesIO(data))
    columns: list[str] = []
    with archive.open(archive.namelist()[0]) as file:
        for cells in csv.reader(io.TextIOWrapper(file, "utf-8", "replace")):
            if len(cells) < 4 or not ",".join(cells[1:3]).startswith(name):
                continue
            if cells[0] == "I":
                columns = cells[4:]
            elif cells[0] == "D":
                yield dict(zip(columns, cells[4:]))


def sample(names: list[str], recent: int = 10, every: int = 8) -> list[str]:
    """The latest few days, then one in every eight."""
    names = sorted(set(names))
    return names[-recent:] + names[:-recent][::-every]


def binding_ids(data: bytes) -> set[str]:
    """Constraints that limited dispatch in one day's archive, which holds a zip for every 5 minutes."""
    day = zipfile.ZipFile(io.BytesIO(data))
    rows = (row for name in day.namelist() for row in table_rows(day.read(name), "DISPATCH,CONSTRAINT"))
    return {row["CONSTRAINTID"] for row in rows if float(row["MARGINALVALUE"] or 0)}


def definitions(data: bytes, wanted: set[str]) -> dict[str, list[str]]:
    """The last definition of each wanted constraint."""
    found = {}
    for row in table_rows(data, "GENCONDATA,"):
        if row["GENCONID"] in wanted:
            found[row["GENCONID"]] = [" ".join(row[field].split()) for field in ("DESCRIPTION", "IMPACT", "LIMITTYPE")]
    return found


def monthly_archives(table: str = "GENCONDATA"):
    """Each month's new and changed rows of a table, oldest first. GENCONDATA is the constraints themselves."""
    today = date.today()
    for year in range(FIRST_YEAR, today.year + 1):
        for month in range(1, 13):
            if (year, month) >= (today.year, today.month):
                return
            folder = f"{ARCHIVE}{year}/MMSDM_{year}_{month:02}/MMSDM_Historical_Data_SQLLoader/DATA/"
            stamp = f"{year}{month:02}010000"
            for name in (f"PUBLIC_ARCHIVE%23{table}%23FILE01%23{stamp}.zip", f"PUBLIC_DVD_{table}_{stamp}.zip"):
                try:
                    yield fetch(folder + name)
                    break
                except urllib.error.HTTPError as error:
                    if error.code != 404:
                        raise


def main() -> None:
    known = RECENT | (json.loads(OUTPUT.read_text()) if OUTPUT.exists() else {})
    listing = fetch(DISPATCH).decode("utf-8", "replace")
    wanted = set(known)
    for name in sample(re.findall(r"PUBLIC_DISPATCHIS_\d+\.zip", listing)):
        wanted |= binding_ids(fetch(DISPATCH + name))
        print(f"{name}: {len(wanted)} constraints so far", flush=True)
    for data in monthly_archives():
        known.update(definitions(data, wanted))

    if len(known) < 300:
        raise SystemExit(f"Only found {len(known)} constraints; has the archive layout changed?")
    lines = ",\n".join(f"{json.dumps(k)}:{json.dumps(v)}" for k, v in sorted(known.items()))
    OUTPUT.write_text("{\n" + lines + "\n}\n")
    print(f"Wrote {len(known)} constraints to {OUTPUT}, with {len(wanted - set(known))} left undescribed")


if __name__ == "__main__":
    main()

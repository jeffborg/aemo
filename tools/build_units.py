"""Rebuild web/units.json (DUID -> fuel, region, station and maximum MW) from AEMO's NEM registration list.

Run occasionally to pick up newly registered units:

    python3 tools/build_units.py
"""

from __future__ import annotations

import io
import json
import re
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

SOURCE = (
    "https://www.aemo.com.au/-/media/files/electricity/nem/"
    "participant_information/nem-registration-and-exemption-list.xlsx"
)
OUTPUT = Path(__file__).resolve().parent.parent / "web" / "units.json"
# Units that report SCADA under a DUID the registration list doesn't use.
EXTRA_UNITS = {"PORTWF": ["wind", "VIC1", "Portland Wind Farm", 149]}
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def sheet_rows(workbook: zipfile.ZipFile, name: str, strings: list[str]):
    for row in ET.fromstring(workbook.read(name)).iter(f"{NS}row"):
        cells = {}
        for cell in row:
            value = cell.find(f"{NS}v")
            if value is not None:
                column = re.match(r"[A-Z]+", cell.get("r"))[0]
                text = strings[int(value.text)] if cell.get("t") == "s" else value.text
                cells[column] = text.strip()
        yield cells


def classify(primary: str, descriptor: str) -> str:
    primary, descriptor = primary.lower(), descriptor.lower()
    if primary.startswith("battery") or primary.startswith("dc-coupled"):
        return "battery"
    if primary in ("solar", "wind", "hydro"):
        return primary
    if "biomass" in primary:
        return "other"
    if "brown coal" in descriptor:
        return "brown_coal"
    if "black coal" in descriptor:
        return "black_coal"
    if "gas" in descriptor or "methane" in descriptor or "ethane" in descriptor:
        return "gas"
    return "other"


def megawatts(text: str) -> float:
    try:
        value = round(float(text), 1)
    except ValueError:  # blank or "-"
        return 0
    return int(value) if value == int(value) else value


def main() -> None:
    request = urllib.request.Request(SOURCE, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        workbook = zipfile.ZipFile(io.BytesIO(response.read()))
    strings = [
        "".join(node.text or "" for node in item.iter(f"{NS}t"))
        for item in ET.fromstring(workbook.read("xl/sharedStrings.xml"))
    ]

    units = dict(EXTRA_UNITS)
    for name in workbook.namelist():
        if not re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name):
            continue
        rows = sheet_rows(workbook, name, strings)
        header = {title: column for column, title in next(rows, {}).items()}
        if "DUID" not in header or "Dispatch Type" not in header:
            continue
        for row in rows:
            get = lambda title: row.get(header[title], "")
            duid, region = get("DUID"), get("Region")
            if not duid or duid == "-" or get("Dispatch Type") == "Load":
                continue
            fuel = classify(get("Fuel Source - Primary"), get("Fuel Source - Descriptor"))
            units[duid] = [fuel, region, get("Station Name"), megawatts(get("Max Cap generation (MW)"))]

    if len(units) < 300:
        raise SystemExit(f"Only found {len(units)} units; has the spreadsheet layout changed?")
    lines = ",\n".join(f"{json.dumps(k)}:{json.dumps(v)}" for k, v in sorted(units.items()))
    OUTPUT.write_text("{\n" + lines + "\n}\n")
    print(f"Wrote {len(units)} units to {OUTPUT}")


if __name__ == "__main__":
    main()

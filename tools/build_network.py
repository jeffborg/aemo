"""Rebuild web/network.json (the high-voltage lines) and web/limits.json (where each constraint is, and who it holds back).

Line routes come from OpenStreetMap, matched to the places AEMO names in web/constraints.json. The generators
come from AEMO's monthly archive. Run it after tools/build_constraints.py:

    python3 -m tools.build_network
"""

from __future__ import annotations

import heapq
import json
import math
import re
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

from tools.build_constraints import fetch, monthly_archives, table_rows
from tools.build_daily import fetch_registrations

WEB = Path(__file__).resolve().parent.parent / "web"
OVERPASS = "https://overpass-api.de/api/interpreter"
AREA = "(-44,134,-15,154.5)"
LINES = f'[out:json][timeout:250];way[power~"^(line|cable)$"][voltage~"(^|;)(110|132|220|275|330|500)000"]["line"!~"^(bay|busbar)$"]{AREA};out tags geom;'
SUBSTATIONS = f"[out:json][timeout:200];nwr[power=substation][name]{AREA};out tags center;"
PLANTS = f'[out:json][timeout:200];nwr[power~"^(plant|generator)$"][name]{AREA};out tags center;'

# Roughly where each region is, as south, north, west and east
REGION_BOUNDS = {
    "QLD1": (-29.3, -9, 137.9, 154),
    "NSW1": (-37.6, -28.1, 140.9, 154),
    "VIC1": (-39.3, -33.9, 140.9, 150.1),
    "SA1": (-38.2, -25.9, 128.9, 141.1),
    "TAS1": (-43.8, -39.4, 143.7, 148.6),
}

# How AEMO writes a place, where OpenStreetMap has another name for it
ALIASES = {
    "chapel st": "chapel street",
    "georgetown": "george town",
    "herons creek tee": "herons creek",
    "herron creek tee": "herons creek",
    "hwts": "hazelwood",
    "metz tee": "metz",
    "palmwood": "palmwoods",
    "raliegh": "raleigh",
    "roberstown": "robertstown",
    "saphhire": "sapphire",
    "smts": "south morang",
    "tailembend": "tailem bend",
}
MOST_GENERATORS = 12


def ask_overpass(query: str) -> list[dict]:
    data = urllib.parse.urlencode({"data": query}).encode()
    request = urllib.request.Request(OVERPASS, data, {"User-Agent": "aemo.borgs.net network builder"})
    with urllib.request.urlopen(request, timeout=300) as response:
        return json.load(response)["elements"]


def normalise(name: str) -> str:
    """The place a substation's name refers to: "Mt. Piper 330kV Substation" is "mount piper"."""
    name = re.sub(r"\([^)]*\)", " ", name.lower())
    name = re.sub(r"\bmt\b\.?", "mount", name)
    name = re.sub(r"\b[ht]\d+[ _]?(?=[a-z])", " ", name)  # Queensland's site codes, like H5
    name = re.sub(r"\b\d+(/\d+)*\s*kv\b", " ", name)
    name = re.sub(
        r"\b(ausnet|powercor|zone|terminal|sub ?transmission|transmission|bulk supply|switching|customer|substation|station|switchyard|sts|bsp|zs|ts|ps|power)\b",
        " ",
        name,
    )
    return re.sub(r"[^a-z]+", " ", name).strip()


def station_key(name: str) -> str:
    """What tells one power station from another: "Parkes Solar Farm" is "parkes"."""
    name = re.sub(r"\bmt\b\.?", "mount", re.sub(r"\([^)]*\)", " ", name.lower()))
    name = re.sub(
        r"\b(solar|wind|farm|power|station|hydro|hydroelectric|battery|bess|energy|storage|system|project|plant|park|hybrid|stage|units?|gas|turbine|the|gt|ps|sf|wf|\d+|i+|generating|renewable|hub)\b",
        " ",
        name,
    )
    return re.sub(r"[^a-z]+", " ", name).strip()


def distance(a: tuple, b: tuple) -> float:
    """Kilometres between two (lat, lon) points, near enough over a few hundred of them."""
    return math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * math.cos(math.radians(a[0])))


class Network:
    """Lines joined where they meet, to find the way from one substation to another."""

    def __init__(self, lines: list[dict], substations: list[dict]):
        self.lines = lines
        self.places: dict[str, list[tuple]] = defaultdict(list)
        for each in substations:
            centre = each.get("center") or each
            self.places[normalise(each["tags"]["name"])].append((centre["lat"], centre["lon"]))
        self.shapes = [[(p["lat"], p["lon"]) for p in line["geometry"]] for line in lines]
        self.joins: dict[tuple, list] = defaultdict(list)
        self.by_number: dict[str, list[int]] = defaultdict(list)
        self.cells: dict[tuple, list] = defaultdict(list)
        for i, shape in enumerate(self.shapes):
            length = sum(distance(a, b) for a, b in zip(shape, shape[1:]))
            self.joins[shape[0]].append((shape[-1], length, i))
            self.joins[shape[-1]].append((shape[0], length, i))
            for number in re.split(r"[;/, ]+", lines[i]["tags"].get("ref", "")):
                self.by_number[number.lstrip("0")].append(i)
        for node in self.joins:
            self.cells[self._cell(node)].append(node)

    @staticmethod
    def _cell(point: tuple) -> tuple:
        return int(point[0] * 20), int(point[1] * 20)

    def near(self, point: tuple, within: float = 1.2) -> list[tuple]:
        row, column = self._cell(point)
        cells = [(row + a, column + b) for a in (-1, 0, 1) for b in (-1, 0, 1)]
        return [node for cell in cells for node in self.cells.get(cell, ()) if distance(node, point) < within]

    def find(self, name: str) -> list[tuple]:
        name = normalise(name)
        return self.places.get(ALIASES.get(name, name), [])

    def route(self, start: str, end: str, voltage: str | None = None) -> tuple[list[int], list[tuple]]:
        """The lines of the shortest way between two places and where those are, or nothing if it wanders too far to be one line."""
        best = None
        for a in self.find(start):
            for b in self.find(end):
                straight = distance(a, b)
                if straight < 0.5:
                    continue
                goal = set(self.near(b))
                queue = [(0.0, node, ()) for node in self.near(a)]
                heapq.heapify(queue)
                done = set()
                while queue:
                    length, node, used = heapq.heappop(queue)
                    if length > straight * 1.6 + 4 or (best and length >= best[0]):
                        break
                    if node in goal:
                        best = (length, used, [a, b])
                        break
                    if node in done:
                        continue
                    done.add(node)
                    for other, extra, i in self.joins[node]:
                        if other not in done and (not voltage or f"{voltage}000" in self.lines[i]["tags"]["voltage"].split(";")):
                            heapq.heappush(queue, (length + extra, other, (*used, i)))
        return (list(best[1]), best[2]) if best else ([], [])


def clauses(description: str) -> dict[str, str]:
    """Which part of AEMO's wording names the line that is full, the one that might trip, and the one that is out."""
    text = re.sub(r"\s*\[Note.*$|\s*[,.;]?\s*Feed ?back\b.*$", "", description, flags=re.I)
    found = {}
    out = re.match(r"Out ?= ?(.+?)(?:, ?| (?=(?:avoid|limit|prevent|maintain|manage)\b)|$)", text, re.I)
    if out and not re.match(r"nil\b", out[1], re.I):
        found["out"] = out[1]
    rest = text[out.end():] if out else text
    trip = re.search(r"\b(?:on|for|following|contingency)(?: fault and)?(?: the)? (?:trip|loss) (?:of )?(?:the )?([^,.;]+)", rest, re.I)
    if trip and not re.match(r"nil\b", trip[1], re.I):
        found["trip"] = trip[1]
    before = rest[: trip.start()] if trip else rest
    full = re.search(r"\b(?:avoid|prevent)(?: pre-contingent)? (?:O/?L|overload(?:ing)?)\b(?: (?:of|on))?(.+)", before, re.I) or re.match(
        r"(?:limit|avoid) (.+?)(?: O/L| line flow|$)", before, re.I
    )
    if full:
        found["full"] = full[1]
    return found


def places_named(clause: str) -> list[tuple[str, str, str | None]]:
    """The (from, to, voltage) of each line in a clause. "A to B to C" is two."""
    voltage = re.search(r"\b(110|132|220|275|330|500) ?kV", clause, re.I)
    clause = re.sub(r"\([^)]*\)|#\d+|\bNo\.? ?\d+", " ", clause)
    clause = re.sub(r"\b(110|132|220|275|330|500) ?kV.*?(?= to | or |$)", " ", clause, flags=re.I)
    clause = re.sub(r"(?<=[a-z])(132|330)\b|\b(132|330)\b", " ", clause)
    clause = re.sub(r"\b[HT]\d+[ _]?(?=[A-Z])", "", clause)
    clause = re.sub(r"\busing \d+ min.*?rating\b|\bkV\b", " ", clause, flags=re.I)
    clause = re.sub(r"\b(a|one|either|both|of|the|other|remaining|parallel|lines?|circuits?|T)\b", " ", clause, flags=re.I)
    found = []
    for part in re.split(r"\bor\b|\band\b|;|\bOR\b", clause):
        stops = [" ".join(stop.split()) for stop in re.split(r"\bto\b|-|–", part)]
        stops = [stop for stop in stops if stop]
        found += [(a, b, voltage and voltage[1]) for a, b in zip(stops, stops[1:])]
    return found


def numbers_in(clause: str) -> list[str]:
    """Line numbers, such as 94T and 51 in "(94T/1)" or "(051 or 60)"."""
    return [
        number.lstrip("0")
        for inside in re.findall(r"\(([^)]*)\)", clause)
        for number in re.findall(r"\b(\d{1,4}[A-Z]?\d?|[A-Z]\d)(?:/\d)?\b", inside)
        if len(number) > 1
    ]


def locate(clause: str, network: Network) -> tuple[list[list], list[int]]:
    """The places joined as [name, lat, lon], and the lines that join them, going by name unless the line's number says otherwise."""
    places, lines = {}, []
    for start, end, voltage in places_named(clause):
        found, spots = network.route(start, end, voltage)
        if not found:
            found, spots = network.route(start, end)
        # Only trust a number near one of the places, as some are used in more than one state
        ends = [point for name in (start, end) for point in network.find(name)]
        numbered = {i for number in numbers_in(clause) for i in network.by_number.get(number, [])}
        if not numbered & set(found) and any(distance(tip, point) < 3 for i in numbered for tip in (network.shapes[i][0], network.shapes[i][-1]) for point in ends):
            found = sorted(numbered)
            tips = [tip for i in found for tip in (network.shapes[i][0], network.shapes[i][-1])]
            spots = [next((point for point in network.find(name) if any(distance(tip, point) < 3 for tip in tips)), None) for name in (start, end)]
        if found:
            places.update({name: [name, *(round(value * 1000) for value in spot)] for name, spot in zip((start, end), spots) if spot})
            lines += [i for i in found if i not in lines]
    return list(places.values()), lines


def simplify(points: list[tuple], within: float = 0.002) -> list[tuple]:
    """Drop the points that hardly bend a line."""
    if len(points) < 3:
        return points
    (y0, x0), (y1, x1) = points[0], points[-1]
    span = math.hypot(y1 - y0, x1 - x0)
    off = [abs((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / span if span else math.hypot(y - y0, x - x0) for y, x in points[1:-1]]
    worst = max(range(len(off)), key=off.__getitem__)
    if off[worst] < within:
        return [points[0], points[-1]]
    return simplify(points[: worst + 2], within)[:-1] + simplify(points[worst + 1 :], within)


def compact(shape: list[tuple]) -> list[int]:
    """Latitudes and longitudes in thousandths of a degree, in one flat list."""
    return [round(value * 1000) for point in simplify(shape) for value in point]


def generators(archives, wanted: set[str]) -> dict[str, dict[str, float]]:
    """{constraint: {connection point: factor}} from each constraint's latest version."""
    versions: dict[str, tuple] = {}
    factors: dict[str, dict[str, float]] = {}
    for data in archives:
        for row in table_rows(data, "SPDC"):
            key = row["GENCONID"]
            if key not in wanted or row.get("BIDTYPE", "ENERGY") not in ("ENERGY", ""):
                continue
            version = (row["EFFECTIVEDATE"], int(row["VERSIONNO"]))
            if version > versions.get(key, ("", 0)):
                versions[key], factors[key] = version, {}
            if version == versions[key]:
                factors[key][row["CONNECTIONPOINTID"]] = float(row["FACTOR"])
    return factors


def place_stations(plants: list[dict], units: dict) -> dict[str, tuple]:
    """{station: (lat, lon)}, leaving out any whose name fits somewhere else too."""
    spots: dict[str, list[tuple]] = defaultdict(list)
    for plant in plants:
        centre = plant.get("center") or plant
        spots[station_key(plant["tags"]["name"])].append((centre["lat"], centre["lon"]))
    placed = {}
    for _, region, station, *_ in units.values():
        south, north, west, east = REGION_BOUNDS[region]
        near = [(lat, lon) for lat, lon in spots.get(station_key(station), []) if south < lat < north and west < lon < east]
        if near and station_key(station) and all(distance(near[0], other) < 15 for other in near):
            placed[station] = near[0]
    return placed


def held_back(factors: dict[str, float], stations: dict[str, set[tuple[str, str]]], placed: dict[str, tuple]) -> list[list]:
    """[[station, fuel, share of the strongest, and its lat and lon if known]], strongest first. A positive factor adds to what is limited."""
    strongest: dict[tuple, float] = {}
    for point, factor in factors.items():
        for station in stations.get(point, ()):
            strongest[station] = max(factor, strongest.get(station, 0))
    top = max(strongest.values(), default=0)
    found = sorted(((name, fuel, round(100 * factor / top)) for (name, fuel), factor in strongest.items() if factor > 0), key=lambda each: (-each[2], each[0]))
    return [[*each, *(round(value * 1000) for value in placed.get(each[0], ()))] for each in found if each[2]]


def read_stations(registrations: bytes, units: dict) -> dict[str, set[tuple[str, str]]]:
    """{connection point: {(station, fuel)}}"""
    found: dict[str, set] = defaultdict(set)
    for row in table_rows(registrations, "PARTICIPANT_REGISTRATION,DUDETAILSUMMARY"):
        if row["DUID"] in units and row["DISPATCHTYPE"] != "LOAD":
            fuel, _, station, *_ = units[row["DUID"]]
            found[row["CONNECTIONPOINTID"]].add((station, fuel))
    return found


def build(constraints: dict, network: Network, factors: dict, stations: dict, placed: dict) -> dict:
    """{constraint: {full, trip, out: {places, lines}, gens, count}}, with only what is known."""
    limits = {}
    for key, (description, *_) in constraints.items():
        # Frequency and ramping constraints aren't anywhere in particular
        if key.startswith(("F_", "F-", "#")):
            continue
        entry = {}
        for role, clause in clauses(description).items():
            places, lines = locate(clause, network)
            if lines:
                entry[role] = {"places": places, "lines": lines}
        held = held_back(factors.get(key, {}), stations, placed)
        if held:
            entry["gens"], entry["count"] = held[:MOST_GENERATORS], len(held)
        if entry:
            limits[key] = entry
    return limits


def main() -> None:
    constraints = json.loads((WEB / "constraints.json").read_text())
    units = json.loads((WEB / "units.json").read_text())
    network = Network(ask_overpass(LINES), ask_overpass(SUBSTATIONS))
    if len(network.lines) < 2000:
        raise SystemExit(f"Only found {len(network.lines)} lines; is OpenStreetMap's query service working?")
    factors = generators(monthly_archives("SPDCONNECTIONPOINTCONSTRAINT"), set(constraints))
    limits = build(constraints, network, factors, read_stations(fetch_registrations(), units), place_stations(ask_overpass(PLANTS), units))
    drawn = sum(any(role in entry for role in ("full", "trip", "out")) for entry in limits.values())
    lines = [[int(line["tags"]["voltage"].split(";")[0]) // 1000, *compact(shape)] for line, shape in zip(network.lines, network.shapes)]
    (WEB / "network.json").write_text(json.dumps(lines, separators=(",", ":")) + "\n")
    body = ",\n".join(f"{json.dumps(key)}:{json.dumps(entry, separators=(',', ':'))}" for key, entry in sorted(limits.items()))
    (WEB / "limits.json").write_text("{\n" + body + "\n}\n")
    print(f"Wrote {len(lines)} lines and {len(limits)} constraints, {drawn} of them on the map")


if __name__ == "__main__":
    main()

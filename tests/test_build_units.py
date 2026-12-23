from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("build_units", ROOT / "tools" / "build_units.py")
build_units = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build_units)


class BuildUnitsTests(unittest.TestCase):
    def test_classifies_registration_list_fuels(self) -> None:
        cases = {
            ("Fossil", "Black Coal"): "black_coal",
            ("Fossil", "Brown Coal"): "brown_coal",
            ("Fossil", "Natural Gas / Fuel Oil"): "gas",
            ("Fossil", "Coal Seam Methane"): "gas",
            ("Fossil", "Waste Coal Mine Gas"): "gas",
            ("Fossil", "Diesel"): "other",
            ("Renewable/ Biomass / Waste", "Landfill Methane / Landfill Gas"): "other",
            ("Battery Storage", "Grid"): "battery",
            ("DC-Coupled Battery Storage and Solar", "Solar"): "battery",
            ("Hydro", "Water"): "hydro",
            ("Solar", "solar"): "solar",
        }
        for (primary, descriptor), expected in cases.items():
            with self.subTest(primary=primary, descriptor=descriptor):
                self.assertEqual(build_units.classify(primary, descriptor), expected)

    def test_published_units_are_usable(self) -> None:
        units = json.loads((ROOT / "web" / "units.json").read_text())
        self.assertGreater(len(units), 300)
        fuels = {"black_coal", "brown_coal", "gas", "hydro", "wind", "solar", "battery", "other"}
        regions = {"NSW1", "QLD1", "SA1", "TAS1", "VIC1"}
        for duid, (fuel, region, station, maximum) in units.items():
            with self.subTest(duid=duid):
                self.assertTrue(station)
                self.assertGreaterEqual(maximum, 0)
                self.assertIn(fuel, fuels)
                self.assertIn(region, regions)


if __name__ == "__main__":
    unittest.main()

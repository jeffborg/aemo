import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tools import build_daily

UNITS = {"SF1": ["solar", "NSW1", "Sunny", 100], "SF2": ["solar", "NSW1", "Bright", 100], "BW01": ["black_coal", "NSW1", "Bayswater", 660]}


def zipped(text):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("a.CSV", text)
    return buffer.getvalue()


def dispatch(*rows):
    lines = ["I,DISPATCH,UNIT_SOLUTION,6,SETTLEMENTDATE,DUID,INTERVENTION,INITIALMW,TOTALCLEARED"]
    return zipped("\n".join(lines + [f'D,DISPATCH,UNIT_SOLUTION,6,"2026/12/{time}:00",{rest}' for time, rest in rows]) + "\n")


class BuildDailyTests(unittest.TestCase):
    def test_the_trading_day_runs_from_0405_to_0400(self):
        self.assertEqual(build_daily.interval_index("20261228", "2026/12/28 04:05:00"), 0)
        self.assertEqual(build_daily.interval_index("20261228", "2026/12/29 04:00:00"), 287)

    def test_error_is_target_less_the_next_reading(self):
        targets = build_daily.read_targets(
            "20261228",
            dispatch(("28 04:05", "SF1,0,50,60"), ("28 04:10", "SF1,0,45,70"), ("28 04:15", "SF1,0,90,80"), ("28 04:05", "SF2,0,10,10"), ("28 04:10", "SF2,0,12,12")),
        )
        found = build_daily.dispatch_errors(targets, UNITS)
        self.assertEqual(found["series"]["NSW1|solar"][:4], [15 - 2, -20, None, None])
        self.assertEqual(found["misses"], {"NSW1": [["SF1", 1, 70, 90], ["SF2", 0, 10, 12]]})

    def test_a_gap_is_left_empty_not_zero(self):
        targets = build_daily.read_targets("20261228", dispatch(("28 04:05", "SF1,0,50,60"), ("28 04:15", "SF1,0,90,80")))
        self.assertEqual(set(build_daily.dispatch_errors(targets, UNITS)["series"]["NSW1|solar"]), {None})

    def test_interventions_use_what_was_physically_dispatched(self):
        for order in ((0, 1), (1, 0)):
            rows = [("28 04:05", f"BW01,{run},300,{400 if run else 999}") for run in order]
            self.assertEqual(build_daily.read_targets("20261228", dispatch(*rows))["BW01"][0], (300, 400))

    def test_loss_factors_are_the_ones_in_force(self):
        header = "I,PARTICIPANT_REGISTRATION,DUDETAILSUMMARY,7,DUID,START_DATE,END_DATE,DISPATCHTYPE,REGIONID,MINIMUM_ENERGY_PRICE\n"
        row = 'D,PARTICIPANT_REGISTRATION,DUDETAILSUMMARY,7,{},"{} 00:00:00","{} 00:00:00",{},NSW1,{}\n'
        data = zipped(
            header
            + row.format("BW01", "2025/07/01", "2026/07/01", "GENERATOR", -963.7)
            + row.format("BW01", "2026/07/01", "2999/12/31", "GENERATOR", -962.3)
            + row.format("PUMP", "2026/07/01", "2999/12/31", "LOAD", -1000)
        )
        self.assertEqual(build_daily.read_loss_factors("20261228", data), {"BW01": ("NSW1", 0.9623)})

    def test_the_bid_in_force_is_stacked_by_regional_price_up_to_what_was_available(self):
        dispatched = zipped(
            "I,DISPATCH,UNIT_SOLUTION,6,SETTLEMENTDATE,DUID,AVAILABILITY\n"
            'D,DISPATCH,UNIT_SOLUTION,6,"2026/12/28 04:05:00",BW01,500\n'
            'D,DISPATCH,UNIT_SOLUTION,6,"2026/12/28 04:10:00",BW01,250\n'
            "I,DISPATCH,OFFERTRK,1,SETTLEMENTDATE,DUID,BIDTYPE,BIDOFFERDATE\n"
            'D,DISPATCH,OFFERTRK,1,"2026/12/28 04:05:00",BW01,ENERGY,OLD\n'
            'D,DISPATCH,OFFERTRK,1,"2026/12/28 04:10:00",BW01,ENERGY,NEW\n'
            'D,DISPATCH,OFFERTRK,1,"2026/12/28 04:10:00",BW01,RAISEREG,OLD\n'
        )
        numbers = range(1, 11)
        # $48 at a loss factor of 0.96 is $50 at the regional price, so it belongs to the next group up
        prices = "-960,0,48,90,100,200,300,400,5000,22000"
        bids = zipped(
            f"I,BIDS,BIDDAYOFFER,4,DUID,OFFERDATE,DIRECTION,{','.join(f'PRICEBAND{n}' for n in numbers)}\n"
            f"D,BIDS,BIDDAYOFFER,4,BW01,OLD,GEN,{prices}\n"
            f"D,BIDS,BIDDAYOFFER,4,BW01,NEW,GEN,{prices}\n"
            f"I,BIDS,BIDOFFERPERIOD_SPARSE,1,DUID,OFFERDATETIME,DIRECTION,PERIODID,PERIODIDTO,MAXAVAIL,{','.join(f'BANDAVAIL{n}' for n in numbers)}\n"
            "D,BIDS,BIDOFFERPERIOD_SPARSE,1,BW01,OLD,GEN,1,288,400,100,50,200,0,0,0,0,0,0,300\n"
            "D,BIDS,BIDOFFERPERIOD_SPARSE,1,BW01,NEW,GEN,1,288,660,200,0,100,0,0,0,0,0,0,300\n"
            "D,BIDS,BIDOFFERPERIOD_SPARSE,1,BW01,NEW,LOAD,1,288,660,999,0,0,0,0,0,0,0,0,0\n"
        )
        stack = build_daily.bid_stack("20261228", dispatched, bids, {"BW01": ("NSW1", 0.96)})
        self.assertEqual([group[0] for group in stack["NSW1"]], [100, 50, 200, 0, 0, 50])
        self.assertEqual([group[1] for group in stack["NSW1"]], [200, 0, 50, 0, 0, 0])
        self.assertEqual(sum(group[2] for group in stack["NSW1"]), 0)

    def test_demand_and_local_output_come_from_the_pricing_run(self):
        data = zipped(
            "I,DREGION,,3,SETTLEMENTDATE,REGIONID,INTERVENTION,TOTALDEMAND,DISPATCHABLEGENERATION\n"
            'D,DREGION,,3,"2026/12/28 04:05:00",NSW1,0,8896.97,9410.94\n'
            'D,DREGION,,3,"2026/12/28 04:05:00",NSW1,1,1,1\n'
        )
        found = build_daily.read_demand("20261228", data)
        self.assertEqual(found["demand"]["NSW1"][:2], [8897, None])
        self.assertEqual(found["output"]["NSW1"][:2], [9411, None])

    def test_file_names_with_and_without_a_time(self):
        listing = b'HREF="/a/PUBLIC_PRICES_202612280000_20261229040502.zip" HREF="/a/PUBLIC_NEXT_DAY_DISPATCH_20261227_0000000556460628.zip"'
        with mock.patch.object(build_daily, "fetch", lambda _: listing):
            self.assertEqual(sorted(build_daily.published("x")), ["20261227", "20261228"])

    def test_only_missing_days_are_built_and_old_ones_go(self):
        built = []
        reports = {"errors": (lambda day, links, units: built.append(day) or {"day": day}, ["Next_Day_Dispatch"])}
        days = {f"202612{day:02}": "link" for day in range(1, 31)}
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(build_daily, "REPORTS", reports), mock.patch.object(build_daily, "published", lambda _: days):
            output = Path(folder)
            (output / "errors").mkdir()
            for day in ("20261201", "20261230"):
                (output / "errors" / f"{day}.json").write_text("{}")
            build_daily.update(output)
            self.assertEqual(built, [f"202612{day:02}" for day in range(3, 30)])
            self.assertFalse((output / "errors" / "20261201.json").exists())
            self.assertEqual(json.loads((output / "days.json").read_text())["errors"][-1], "20261230")


if __name__ == "__main__":
    unittest.main()

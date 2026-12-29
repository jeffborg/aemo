import unittest

from tools import build_network
from tools.build_network import Network, clauses, held_back, locate, normalise, numbers_in, place_stations, places_named, simplify


def line(ref, voltage, *points):
    return {"tags": {"voltage": voltage, "ref": ref}, "geometry": [{"lat": lat, "lon": lon} for lat, lon in points]}


def substation(name, lat, lon):
    return {"tags": {"name": name}, "lat": lat, "lon": lon}


NETWORK = Network(
    [
        line("94T", "132000", (-33.0, 149.0), (-33.1, 149.1)),
        line("94T", "132000", (-33.1, 149.1), (-33.2, 149.2)),
        line("72", "330000", (-33.0, 149.0), (-33.2, 149.2)),
        line("9X1", "132000", (-33.2, 149.2), (-33.5, 149.2)),
    ],
    [substation("Molong 132kV Substation", -33.0, 149.0), substation("Orange North STS", -33.2, 149.2)],
)


class BuildNetworkTests(unittest.TestCase):
    def test_place_names_lose_what_kind_of_place_they_are(self):
        self.assertEqual(normalise("Mt. Piper 330kV Transmission Substation"), "mount piper")
        self.assertEqual(normalise("H5 Woolooga"), "woolooga")

    def test_descriptions_split_into_what_each_line_is_for(self):
        found = clauses("Out= Nil, avoid O/L Molong to Orange North (94T) 132kV line on trip of Wellington to Mt Piper (72) 330kV line, Feedback")
        self.assertEqual(found, {"full": " Molong to Orange North (94T) 132kV line ", "trip": "Wellington to Mt Piper (72) 330kV line"})
        found = clauses("Out= Molong to Orange North (94T) 132kV line, avoid O/L Lismore to Koolkhan (967) on trip of Nil, Feedback")
        self.assertEqual(sorted(found), ["full", "out"])

    def test_places_and_numbers_in_a_clause(self):
        self.assertEqual(places_named("one Tungkillo-Tailem Bend 275kV line 1"), [("Tungkillo", "Tailem Bend", "275")])
        self.assertEqual([pair[:2] for pair in places_named("Horsham to Murra Warra to Kiamal 220kV line")], [("Horsham", "Murra Warra"), ("Murra Warra", "Kiamal")])
        self.assertEqual(numbers_in("Metz Tee to Armidale (966/1) or Wagga (051)"), ["966", "51"])

    def test_a_line_is_found_by_its_places_and_voltage(self):
        places, lines = locate("Molong to Orange North 132kV line", NETWORK)
        self.assertEqual(places, [["Molong", -33000, 149000], ["Orange North", -33200, 149200]])
        self.assertEqual(lines, [0, 1])
        self.assertEqual(locate("Molong to Orange North 330kV line", NETWORK)[1], [2])

    def test_a_number_finds_a_line_when_only_one_end_is_known(self):
        self.assertEqual(locate("Orange North to Somewhere Tee (9X1/2)", NETWORK), ([["Orange North", -33200, 149200]], [3]))
        self.assertEqual(locate("Nowhere to Somewhere (9X1)", NETWORK), ([], []))

    def test_generators_are_ranked_against_the_strongest(self):
        stations = {"P1": {("Sunny", "solar")}, "P2": {("Windy", "wind")}, "P3": {("Helper", "gas")}}
        found = held_back({"P1": 0.8, "P2": 0.4, "P3": -1, "P4": 1}, stations, {"Sunny": (-33.1, 149.05)})
        self.assertEqual(found, [["Sunny", "solar", 100, -33100, 149050], ["Windy", "wind", 50]])

    def test_stations_need_one_spot_in_the_right_state(self):
        units = {"A": ["solar", "NSW1", "Parkes Solar Farm", 50], "B": ["wind", "NSW1", "Twin Wind Farm", 50], "C": ["gas", "QLD1", "Far Power Station", 50]}
        plants = [substation("Parkes Solar Farm", -33.1, 148.1), substation("Twin 1", -33, 148), substation("Twin 2", -30, 151), substation("Far", -37, 145)]
        self.assertEqual(place_stations(plants, units), {"Parkes Solar Farm": (-33.1, 148.1)})

    def test_simplifying_keeps_the_bends(self):
        self.assertEqual(simplify([(0, 0), (0.0001, 1), (0, 2), (1, 2)]), [(0, 0), (0, 2), (1, 2)])

    def test_only_constraints_that_are_somewhere_are_kept(self):
        constraints = {"F_X": ["Out = Molong to Orange North line", "", ""], "N>1": ["Out= Nil, avoid O/L Molong to Orange North 132kV line on trip of Nil", "", ""], "Q": ["Upper limit", "", ""]}
        self.assertEqual(list(build_network.build(constraints, NETWORK, {}, {}, {})), ["N>1"])


if __name__ == "__main__":
    unittest.main()

import io
import unittest
import zipfile

from tools.build_constraints import binding_ids, definitions, sample


def zipped(**files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return buffer.getvalue()


class BuildConstraintsTests(unittest.TestCase):
    def test_binding_ids_come_from_every_interval(self):
        header = "I,DISPATCH,CONSTRAINT,5,CONSTRAINTID,MARGINALVALUE\n"
        first = zipped(a=header + "D,DISPATCH,CONSTRAINT,5,A,-3.5\nD,DISPATCH,CONSTRAINT,5,B,0\n")
        second = zipped(b=header + "D,DISPATCH,CONSTRAINT,5,C,0.01\nD,DISPATCH,CONSTRAINT,5,D,\n")
        self.assertEqual(binding_ids(zipped(one=first, two=second)), {"A", "C"})

    def test_the_last_definition_wins(self):
        data = zipped(
            a='I,GENCONDATA,,5,GENCONID,DESCRIPTION,IMPACT,LIMITTYPE\n'
            'D,GENCONDATA,,5,A,"Old, words",NSW,Thermal\n'
            'D,GENCONDATA,,5,A,"New,  words",NSW,Thermal\n'
            "D,GENCONDATA,,5,B,Not wanted,NSW,Thermal\n"
        )
        self.assertEqual(definitions(data, {"A"}), {"A": ["New, words", "NSW", "Thermal"]})

    def test_sample_keeps_recent_days_and_thins_out_older_ones(self):
        names = [f"{day:02}" for day in range(30)]
        self.assertEqual(sample(names, recent=2, every=10), ["28", "29", "27", "17", "07"])


if __name__ == "__main__":
    unittest.main()

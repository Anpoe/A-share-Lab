import io
import struct
import unittest

from tdx_service import matching_entry, parse_entry


class TdxParserTests(unittest.TestCase):
    def test_a_share_path_filter(self):
        self.assertEqual(matching_entry(r"sh\lday\sh600519.day"), ("SH", "600519"))
        self.assertEqual(matching_entry(r"sz\lday\sz300750.day"), ("SZ", "300750"))
        self.assertEqual(matching_entry(r"bj\lday\bj920001.day"), ("BJ", "920001"))
        self.assertIsNone(matching_entry(r"sh\lday\sh000001.day"))
        self.assertIsNone(matching_entry(r"sh\lday\sh510300.day"))

    def test_binary_day_record(self):
        payload = b"".join(
            [
                struct.pack("<iiiiifii", 20260105, 1000, 1080, 990, 1050, 10_500_000.0, 1_000_000, 0),
                struct.pack("<iiiiifii", 20260106, 1060, 1100, 1050, 1090, 8_720_000.0, 800_000, 0),
            ]
        )
        frame = parse_entry(io.BytesIO(payload), "SZ", "000001")
        self.assertEqual(len(frame), 2)
        self.assertEqual(frame.iloc[0]["symbol"], "000001.SZ")
        self.assertAlmostEqual(frame.iloc[1]["close"], 10.9)
        self.assertAlmostEqual(frame.iloc[1]["gain_pct"], 3.8095238, places=5)


if __name__ == "__main__":
    unittest.main()

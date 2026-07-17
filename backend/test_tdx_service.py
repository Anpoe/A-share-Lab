import io
import struct
import unittest
from datetime import date, timedelta

from tdx_service import matching_entry, parse_entry, sql_feature_columns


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
        self.assertIn("effmax5", frame.columns)

    def test_five_day_efficiency_lookback_excludes_current_day(self):
        records = []
        for offset, close in enumerate((1010, 1020, 1030, 1040, 1050, 1200)):
            records.append(
                struct.pack(
                    "<iiiiifii",
                    20260105 + offset,
                    1000,
                    max(1200, close),
                    990,
                    close,
                    float(close * 1000),
                    1000,
                    0,
                )
            )
        frame = parse_entry(io.BytesIO(b"".join(records)), "SZ", "000001")
        self.assertAlmostEqual(frame.iloc[5]["effmax5"], 0.0005)
        self.assertAlmostEqual(frame.iloc[5]["efficiency"], 0.002)

    def test_reversal_features_exclude_current_day(self):
        records = []
        start = date(2025, 1, 1)
        for offset in range(61):
            current = int((start + timedelta(days=offset)).strftime("%Y%m%d"))
            high = 3000 if offset == 60 else 2000
            close = 1050 if offset == 60 else 1000
            records.append(
                struct.pack("<iiiiifii", current, 1000, high, 950, close, float(close * 1000), 1000, 0)
            )
        frame = parse_entry(io.BytesIO(b"".join(records)), "SZ", "000001")
        self.assertAlmostEqual(frame.iloc[60]["prior_high60"], 20.0)
        self.assertAlmostEqual(frame.iloc[60]["prior_close_high3"], 10.0)

    def test_reversal_feature_columns_use_supported_periods(self):
        _, _, _, bottom = sql_feature_columns(
            {
                "bottomEnabled": True,
                "bottomLookback": 60,
                "bottomDrawdownPct": 20,
                "bottomConfirmDays": 3,
            }
        )
        self.assertEqual(bottom, ("prior_high60", "prior_close_high3"))


if __name__ == "__main__":
    unittest.main()

import tempfile
import unittest
from pathlib import Path

from local_store import (
    delete_history,
    delete_preset,
    get_history,
    list_history,
    list_presets,
    save_history,
    save_preset,
)


class LocalStoreTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.path = Path(self.temporary.name) / "state.sqlite3"

    def tearDown(self):
        self.temporary.cleanup()

    def test_named_preset_is_persisted_and_updated(self):
        first = save_preset("缩量方案", {"volumeRatio": 0.67}, self.path)
        second = save_preset("缩量方案", {"volumeRatio": 0.55}, self.path)

        self.assertEqual(first["id"], second["id"])
        self.assertEqual(list_presets(self.path)[0]["params"]["volumeRatio"], 0.55)
        self.assertTrue(delete_preset(first["id"], self.path))
        self.assertEqual(list_presets(self.path), [])

    def test_backtest_history_keeps_summary_and_full_result(self):
        saved = save_history(
            mode="manual",
            source="tdx",
            start_date="2025-01-01",
            end_date="2025-12-31",
            params={"holdingDays": 1},
            metrics={"totalReturnPct": 12.5, "tradeCount": 21},
            result={"trades": [{"symbol": "600519.SH"}], "equityCurve": []},
            summary={"dataName": "TDX真实日线"},
            path=self.path,
        )

        listed = list_history(path=self.path)
        self.assertEqual(listed[0]["id"], saved["id"])
        self.assertNotIn("result", listed[0])
        detail = get_history(saved["id"], self.path)
        self.assertEqual(detail["result"]["trades"][0]["symbol"], "600519.SH")
        self.assertTrue(delete_history(saved["id"], self.path))
        self.assertEqual(list_history(path=self.path), [])


if __name__ == "__main__":
    unittest.main()

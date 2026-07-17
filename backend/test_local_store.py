import sqlite3
import tempfile
import unittest
from pathlib import Path

from local_store import (
    attach_history_to_optimization_job,
    backfill_optimization_contexts,
    claim_next_optimization_job,
    create_optimization_job,
    delete_history,
    delete_preset,
    finish_optimization_job,
    get_history,
    get_optimization_job,
    list_history,
    list_presets,
    record_optimization_result,
    recover_optimization_jobs,
    request_optimization_cancel,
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

    def test_optimization_job_checkpoints_resume_and_rank_results(self):
        job = create_optimization_job(
            [
                {"params": {"holdingDays": 1}, "startDate": "2025-01-01", "endDate": "2025-12-31"},
                {"params": {"holdingDays": 2}, "startDate": "2025-01-01", "endDate": "2025-12-31"},
                {"params": {"holdingDays": 3}, "startDate": "2025-01-01", "endDate": "2025-12-31"},
            ],
            "calmar",
            self.path,
            context={"parameterKeys": ["holdingDays"], "sweep": {"holdingDays": [1, 2, 3]}},
        )
        self.assertEqual(job["context"]["sweep"]["holdingDays"], [1, 2, 3])
        claimed = claim_next_optimization_job(self.path)
        self.assertEqual(claimed["id"], job["id"])
        record_optimization_result(
            job["id"],
            0,
            result={"params": {"holdingDays": 1}, "metrics": {"calmar": 0.5}},
            error=None,
            attempts=1,
            elapsed_seconds=0.2,
            path=self.path,
        )
        record_optimization_result(
            job["id"],
            1,
            result={"params": {"holdingDays": 2}, "metrics": {"calmar": 1.5}},
            error=None,
            attempts=2,
            elapsed_seconds=0.4,
            path=self.path,
        )
        self.assertEqual(recover_optimization_jobs(self.path), 1)
        resumed = claim_next_optimization_job(self.path)
        self.assertEqual(resumed["completedIndices"], [0, 1])
        finish_optimization_job(job["id"], "completed", path=self.path)
        detail = get_optimization_job(job["id"], include_results=True, path=self.path)
        self.assertEqual(detail["processedCount"], 2)
        self.assertEqual(detail["results"][0]["params"]["holdingDays"], 2)

    def test_queued_optimization_job_can_be_cancelled(self):
        job = create_optimization_job(
            [{"params": {"holdingDays": 1}}],
            "calmar",
            self.path,
        )
        self.assertTrue(request_optimization_cancel(job["id"], self.path))
        cancelled = get_optimization_job(job["id"], path=self.path)
        self.assertEqual(cancelled["status"], "cancelled")

    def test_running_cancelled_job_does_not_resume_after_restart(self):
        job = create_optimization_job(
            [{"params": {"holdingDays": 1}}],
            "calmar",
            self.path,
        )
        claim_next_optimization_job(self.path)
        self.assertTrue(request_optimization_cancel(job["id"], self.path))

        self.assertEqual(recover_optimization_jobs(self.path), 1)
        cancelled = get_optimization_job(job["id"], path=self.path)
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertIsNone(claim_next_optimization_job(self.path))

    def test_existing_optimization_table_is_migrated_for_context(self):
        connection = sqlite3.connect(self.path)
        try:
            connection.execute(
                """
                CREATE TABLE optimization_jobs (
                    id TEXT PRIMARY KEY, status TEXT NOT NULL, metric TEXT NOT NULL,
                    requests_json TEXT NOT NULL, total_count INTEGER NOT NULL,
                    processed_count INTEGER NOT NULL DEFAULT 0,
                    success_count INTEGER NOT NULL DEFAULT 0,
                    failed_count INTEGER NOT NULL DEFAULT 0,
                    cancel_requested INTEGER NOT NULL DEFAULT 0,
                    error TEXT NOT NULL DEFAULT '', history_id INTEGER,
                    created_at TEXT NOT NULL, started_at TEXT, updated_at TEXT NOT NULL,
                    finished_at TEXT
                )
                """
            )
            connection.commit()
        finally:
            connection.close()

        job = create_optimization_job(
            [{"params": {"holdingDays": 1}}],
            "calmar",
            self.path,
            context={"sweep": {"holdingDays": [1, 2]}},
        )
        self.assertEqual(job["context"]["sweep"]["holdingDays"], [1, 2])

    def test_old_job_and_history_context_are_backfilled(self):
        job = create_optimization_job(
            [
                {"params": {"priceMin": 3, "holdingDays": 1, "volumeEnabled": False}},
                {"params": {"priceMin": 5, "holdingDays": 3, "volumeEnabled": True}},
            ],
            "calmar",
            self.path,
        )
        history = save_history(
            mode="optimization",
            source="tdx",
            start_date="2025-01-01",
            end_date="2025-12-31",
            params={"priceMin": 5, "holdingDays": 3},
            metrics={"calmar": 1.2},
            result={"results": [], "metric": "calmar", "combinationCount": 2},
            summary={"combinationCount": 2},
            path=self.path,
        )
        attach_history_to_optimization_job(job["id"], history["id"], self.path)

        self.assertEqual(backfill_optimization_contexts(self.path), 1)
        restored_job = get_optimization_job(job["id"], path=self.path)
        restored_history = get_history(history["id"], self.path)
        self.assertEqual(restored_job["context"]["sweep"]["priceMin"], [3, 5])
        self.assertEqual(restored_job["context"]["sweep"]["volumeEnabled"], [False, True])
        self.assertEqual(restored_history["result"]["context"]["sweep"]["holdingDays"], [1, 3])


if __name__ == "__main__":
    unittest.main()

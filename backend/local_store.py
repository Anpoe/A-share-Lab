from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_STORE_PATH = ROOT / "data" / "app_state.sqlite3"


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _connect(path: Path = DEFAULT_STORE_PATH) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=30)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA foreign_keys=ON")
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS parameter_presets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL COLLATE NOCASE UNIQUE,
            params_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS backtest_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            mode TEXT NOT NULL,
            source TEXT NOT NULL,
            start_date TEXT,
            end_date TEXT,
            params_json TEXT NOT NULL,
            metrics_json TEXT NOT NULL,
            result_json TEXT NOT NULL,
            summary_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS history_created_idx
        ON backtest_history(created_at DESC, id DESC);

        CREATE TABLE IF NOT EXISTS optimization_jobs (
            id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            metric TEXT NOT NULL,
            requests_json TEXT NOT NULL,
            context_json TEXT NOT NULL DEFAULT '{}',
            total_count INTEGER NOT NULL,
            processed_count INTEGER NOT NULL DEFAULT 0,
            success_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            cancel_requested INTEGER NOT NULL DEFAULT 0,
            error TEXT NOT NULL DEFAULT '',
            history_id INTEGER,
            created_at TEXT NOT NULL,
            started_at TEXT,
            updated_at TEXT NOT NULL,
            finished_at TEXT,
            FOREIGN KEY(history_id) REFERENCES backtest_history(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS optimization_job_results (
            job_id TEXT NOT NULL,
            combo_index INTEGER NOT NULL,
            result_json TEXT,
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 1,
            elapsed_seconds REAL NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            PRIMARY KEY(job_id, combo_index),
            FOREIGN KEY(job_id) REFERENCES optimization_jobs(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS optimization_jobs_status_idx
        ON optimization_jobs(status, id);
        """
    )
    optimization_columns = {
        str(row[1]) for row in connection.execute("PRAGMA table_info(optimization_jobs)").fetchall()
    }
    if "context_json" not in optimization_columns:
        connection.execute(
            "ALTER TABLE optimization_jobs ADD COLUMN context_json TEXT NOT NULL DEFAULT '{}'"
        )
    return connection


@contextmanager
def _database(path: Path = DEFAULT_STORE_PATH):
    connection = _connect(path)
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


def save_preset(name: str, params: dict[str, Any], path: Path = DEFAULT_STORE_PATH) -> dict[str, Any]:
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("预设名称不能为空")
    if len(clean_name) > 80:
        raise ValueError("预设名称不能超过80个字符")
    now = _now()
    with _database(path) as connection:
        connection.execute(
            """
            INSERT INTO parameter_presets(name, params_json, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET
                params_json = excluded.params_json,
                updated_at = excluded.updated_at
            """,
            (clean_name, _dump(params), now, now),
        )
        row = connection.execute(
            "SELECT * FROM parameter_presets WHERE name = ? COLLATE NOCASE",
            (clean_name,),
        ).fetchone()
    return _preset_item(row)


def list_presets(path: Path = DEFAULT_STORE_PATH) -> list[dict[str, Any]]:
    with _database(path) as connection:
        rows = connection.execute(
            "SELECT * FROM parameter_presets ORDER BY updated_at DESC, id DESC"
        ).fetchall()
    return [_preset_item(row) for row in rows]


def delete_preset(preset_id: int, path: Path = DEFAULT_STORE_PATH) -> bool:
    with _database(path) as connection:
        cursor = connection.execute("DELETE FROM parameter_presets WHERE id = ?", (preset_id,))
    return cursor.rowcount > 0


def _preset_item(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "params": json.loads(row["params_json"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def save_history(
    *,
    mode: str,
    source: str,
    start_date: str | None,
    end_date: str | None,
    params: dict[str, Any],
    metrics: dict[str, Any],
    result: dict[str, Any],
    summary: dict[str, Any] | None = None,
    path: Path = DEFAULT_STORE_PATH,
) -> dict[str, Any]:
    if mode not in {"manual", "optimization"}:
        raise ValueError("历史记录模式必须是 manual 或 optimization")
    if source not in {"tdx", "csv", "demo"}:
        raise ValueError("未知的数据来源")
    created_at = _now()
    with _database(path) as connection:
        cursor = connection.execute(
            """
            INSERT INTO backtest_history(
                mode, source, start_date, end_date, params_json,
                metrics_json, result_json, summary_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mode,
                source,
                start_date,
                end_date,
                _dump(params),
                _dump(metrics),
                _dump(result),
                _dump(summary or {}),
                created_at,
            ),
        )
        history_id = int(cursor.lastrowid)
    return get_history(history_id, path)


def list_history(limit: int = 100, path: Path = DEFAULT_STORE_PATH) -> list[dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 500))
    with _database(path) as connection:
        rows = connection.execute(
            """
            SELECT id, mode, source, start_date, end_date, params_json,
                   metrics_json, summary_json, created_at
            FROM backtest_history
            ORDER BY id DESC
            LIMIT ?
            """,
            (safe_limit,),
        ).fetchall()
    return [_history_item(row, include_result=False) for row in rows]


def get_history(history_id: int, path: Path = DEFAULT_STORE_PATH) -> dict[str, Any]:
    with _database(path) as connection:
        row = connection.execute(
            "SELECT * FROM backtest_history WHERE id = ?",
            (history_id,),
        ).fetchone()
    if row is None:
        raise KeyError(history_id)
    return _history_item(row, include_result=True)


def delete_history(history_id: int, path: Path = DEFAULT_STORE_PATH) -> bool:
    with _database(path) as connection:
        cursor = connection.execute("DELETE FROM backtest_history WHERE id = ?", (history_id,))
    return cursor.rowcount > 0


def _history_item(row: sqlite3.Row, *, include_result: bool) -> dict[str, Any]:
    item = {
        "id": row["id"],
        "mode": row["mode"],
        "source": row["source"],
        "startDate": row["start_date"],
        "endDate": row["end_date"],
        "params": json.loads(row["params_json"]),
        "metrics": json.loads(row["metrics_json"]),
        "summary": json.loads(row["summary_json"]),
        "createdAt": row["created_at"],
    }
    if include_result:
        item["result"] = json.loads(row["result_json"])
    return item


OPTIMIZATION_METRICS = {
    "calmar",
    "annualizedReturnPct",
    "totalReturnPct",
    "sharpe",
    "winRatePct",
}


def create_optimization_job(
    requests: list[dict[str, Any]],
    metric: str,
    path: Path = DEFAULT_STORE_PATH,
    *,
    context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not requests:
        raise ValueError("参数组合不能为空")
    if metric not in OPTIMIZATION_METRICS:
        raise ValueError("未知的优化排序指标")
    job_id = uuid.uuid4().hex
    now = _now()
    with _database(path) as connection:
        connection.execute(
            """
            INSERT INTO optimization_jobs(
                id, status, metric, requests_json, context_json, total_count,
                created_at, updated_at
            ) VALUES (?, 'queued', ?, ?, ?, ?, ?, ?)
            """,
            (job_id, metric, _dump(requests), _dump(context or {}), len(requests), now, now),
        )
    return get_optimization_job(job_id, path=path)


def backfill_optimization_contexts(path: Path = DEFAULT_STORE_PATH) -> int:
    """Recover exact varied parameter values for jobs created before context storage existed."""
    updated = 0
    with _database(path) as connection:
        rows = connection.execute(
            """
            SELECT id, requests_json, context_json, history_id
            FROM optimization_jobs
            WHERE context_json IS NULL OR context_json = '' OR context_json = '{}'
            """
        ).fetchall()
        for row in rows:
            requests = json.loads(row["requests_json"] or "[]")
            parameter_sets = [item.get("params", {}) for item in requests if isinstance(item, dict)]
            if not parameter_sets:
                continue
            sweep: dict[str, list[int | float]] = {}
            for key in parameter_sets[0]:
                values: list[int | float] = []
                for params in parameter_sets:
                    value = params.get(key)
                    if isinstance(value, bool) or not isinstance(value, (int, float)):
                        continue
                    if value not in values:
                        values.append(value)
                if len(values) > 1:
                    sweep[key] = values
            if not sweep:
                continue
            context = {"parameterKeys": list(sweep), "sweep": sweep}
            connection.execute(
                "UPDATE optimization_jobs SET context_json = ?, updated_at = ? WHERE id = ?",
                (_dump(context), _now(), row["id"]),
            )
            if row["history_id"] is not None:
                history = connection.execute(
                    "SELECT result_json, summary_json FROM backtest_history WHERE id = ?",
                    (row["history_id"],),
                ).fetchone()
                if history is not None:
                    result = json.loads(history["result_json"])
                    summary = json.loads(history["summary_json"])
                    result.setdefault("context", context)
                    summary.setdefault("context", context)
                    connection.execute(
                        """
                        UPDATE backtest_history
                        SET result_json = ?, summary_json = ?
                        WHERE id = ?
                        """,
                        (_dump(result), _dump(summary), row["history_id"]),
                    )
            updated += 1
    return updated


def recover_optimization_jobs(path: Path = DEFAULT_STORE_PATH) -> int:
    now = _now()
    with _database(path) as connection:
        cancelled = connection.execute(
            """
            UPDATE optimization_jobs
            SET status = 'cancelled', updated_at = ?, finished_at = ?,
                error = CASE WHEN error = '' THEN '任务已取消' ELSE error END
            WHERE status = 'running' AND cancel_requested = 1
            """,
            (now, now),
        )
        queued = connection.execute(
            """
            UPDATE optimization_jobs
            SET status = 'queued', updated_at = ?,
                error = CASE
                    WHEN error = '' THEN '服务重启后已自动恢复任务'
                    ELSE error
                END
            WHERE status = 'running' AND cancel_requested = 0
            """,
            (now,),
        )
    return cancelled.rowcount + queued.rowcount


def claim_next_optimization_job(path: Path = DEFAULT_STORE_PATH) -> dict[str, Any] | None:
    connection = _connect(path)
    try:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute(
            """
            SELECT id FROM optimization_jobs
            WHERE status = 'queued' AND cancel_requested = 0
            ORDER BY created_at, id
            LIMIT 1
            """
        ).fetchone()
        if row is None:
            connection.commit()
            return None
        now = _now()
        connection.execute(
            """
            UPDATE optimization_jobs
            SET status = 'running', started_at = COALESCE(started_at, ?),
                updated_at = ?, error = ''
            WHERE id = ?
            """,
            (now, now, row["id"]),
        )
        connection.commit()
        return get_optimization_job(str(row["id"]), include_requests=True, path=path)
    finally:
        connection.close()


def record_optimization_result(
    job_id: str,
    combo_index: int,
    *,
    result: dict[str, Any] | None,
    error: str | None,
    attempts: int,
    elapsed_seconds: float,
    path: Path = DEFAULT_STORE_PATH,
) -> None:
    if (result is None) == (error is None):
        raise ValueError("优化结果必须且只能包含 result 或 error")
    now = _now()
    with _database(path) as connection:
        connection.execute(
            """
            INSERT INTO optimization_job_results(
                job_id, combo_index, result_json, error,
                attempts, elapsed_seconds, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(job_id, combo_index) DO UPDATE SET
                result_json = excluded.result_json,
                error = excluded.error,
                attempts = excluded.attempts,
                elapsed_seconds = excluded.elapsed_seconds,
                created_at = excluded.created_at
            """,
            (
                job_id,
                combo_index,
                _dump(result) if result is not None else None,
                error,
                attempts,
                elapsed_seconds,
                now,
            ),
        )
        counts = connection.execute(
            """
            SELECT count(*), count(result_json), count(error)
            FROM optimization_job_results
            WHERE job_id = ?
            """,
            (job_id,),
        ).fetchone()
        connection.execute(
            """
            UPDATE optimization_jobs
            SET processed_count = ?, success_count = ?, failed_count = ?, updated_at = ?
            WHERE id = ?
            """,
            (int(counts[0]), int(counts[1]), int(counts[2]), now, job_id),
        )


def finish_optimization_job(
    job_id: str,
    status: str,
    error: str = "",
    path: Path = DEFAULT_STORE_PATH,
) -> None:
    if status not in {"completed", "cancelled", "failed"}:
        raise ValueError("无效的优化任务终态")
    now = _now()
    with _database(path) as connection:
        connection.execute(
            """
            UPDATE optimization_jobs
            SET status = ?, error = ?, updated_at = ?, finished_at = ?
            WHERE id = ?
            """,
            (status, error, now, now, job_id),
        )


def attach_history_to_optimization_job(
    job_id: str,
    history_id: int,
    path: Path = DEFAULT_STORE_PATH,
) -> None:
    with _database(path) as connection:
        connection.execute(
            "UPDATE optimization_jobs SET history_id = ?, updated_at = ? WHERE id = ?",
            (history_id, _now(), job_id),
        )


def request_optimization_cancel(job_id: str, path: Path = DEFAULT_STORE_PATH) -> bool:
    now = _now()
    with _database(path) as connection:
        cursor = connection.execute(
            """
            UPDATE optimization_jobs
            SET cancel_requested = 1,
                status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
                finished_at = CASE WHEN status = 'queued' THEN ? ELSE finished_at END,
                updated_at = ?
            WHERE id = ? AND status IN ('queued', 'running')
            """,
            (now, now, job_id),
        )
    return cursor.rowcount > 0


def optimization_cancel_requested(job_id: str, path: Path = DEFAULT_STORE_PATH) -> bool:
    with _database(path) as connection:
        row = connection.execute(
            "SELECT cancel_requested FROM optimization_jobs WHERE id = ?",
            (job_id,),
        ).fetchone()
    return bool(row and row["cancel_requested"])


def get_active_optimization_job(path: Path = DEFAULT_STORE_PATH) -> dict[str, Any] | None:
    with _database(path) as connection:
        row = connection.execute(
            """
            SELECT id FROM optimization_jobs
            WHERE status IN ('queued', 'running')
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """
        ).fetchone()
    return get_optimization_job(str(row["id"]), path=path) if row else None


def get_optimization_job(
    job_id: str,
    *,
    include_results: bool = False,
    include_requests: bool = False,
    path: Path = DEFAULT_STORE_PATH,
) -> dict[str, Any]:
    with _database(path) as connection:
        row = connection.execute(
            "SELECT * FROM optimization_jobs WHERE id = ?",
            (job_id,),
        ).fetchone()
        if row is None:
            raise KeyError(job_id)
        completed_rows = connection.execute(
            "SELECT combo_index FROM optimization_job_results WHERE job_id = ? ORDER BY combo_index",
            (job_id,),
        ).fetchall() if include_requests else []
        result_rows = connection.execute(
            """
            SELECT combo_index, result_json, error, attempts, elapsed_seconds
            FROM optimization_job_results
            WHERE job_id = ?
            ORDER BY combo_index
            """,
            (job_id,),
        ).fetchall() if include_results else []

    item: dict[str, Any] = {
        "id": row["id"],
        "status": row["status"],
        "metric": row["metric"],
        "context": json.loads(row["context_json"] or "{}"),
        "totalCount": row["total_count"],
        "processedCount": row["processed_count"],
        "successCount": row["success_count"],
        "failedCount": row["failed_count"],
        "cancelRequested": bool(row["cancel_requested"]),
        "progressPct": (
            float(row["processed_count"]) / max(int(row["total_count"]), 1) * 100
        ),
        "error": row["error"],
        "historyId": row["history_id"],
        "createdAt": row["created_at"],
        "startedAt": row["started_at"],
        "updatedAt": row["updated_at"],
        "finishedAt": row["finished_at"],
    }
    if include_requests:
        item["requests"] = json.loads(row["requests_json"])
        item["completedIndices"] = [int(result["combo_index"]) for result in completed_rows]
    if include_results:
        successes = [json.loads(result["result_json"]) for result in result_rows if result["result_json"]]
        metric = str(row["metric"])

        def metric_value(result: dict[str, Any]) -> float:
            value = result.get("metrics", {}).get(metric)
            return float(value) if value is not None else float("-inf")

        successes.sort(
            key=metric_value,
            reverse=True,
        )
        item["results"] = successes[:50]
        item["failures"] = [
            {
                "comboIndex": int(result["combo_index"]),
                "error": result["error"],
                "attempts": int(result["attempts"]),
                "elapsedSeconds": float(result["elapsed_seconds"]),
            }
            for result in result_rows
            if result["error"]
        ][-20:]
    return item

from __future__ import annotations

import json
import sqlite3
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
        """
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

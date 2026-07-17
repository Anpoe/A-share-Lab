from __future__ import annotations

import argparse
import logging
import math
import os
import re
import shutil
import threading
import time
import zipfile
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

import duckdb
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from local_store import (
    attach_history_to_optimization_job,
    backfill_optimization_contexts,
    claim_next_optimization_job,
    create_optimization_job,
    delete_history,
    delete_preset,
    finish_optimization_job,
    get_active_optimization_job,
    get_history,
    get_optimization_job,
    list_history,
    list_presets,
    optimization_cancel_requested,
    record_optimization_result,
    recover_optimization_jobs,
    request_optimization_cancel,
    save_history,
    save_preset,
)


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ZIP = ROOT / "hsjday.zip"
DATA_DIR = ROOT / "data" / "tdx"
DB_PATH = DATA_DIR / "market.duckdb"
TEMP_DB_PATH = DATA_DIR / "market.importing.duckdb"
EMA_PERIODS = (10, 20, 50, 60, 100, 120)
VOLUME_PERIODS = (5, 10, 20)
EFFICIENCY_PERIODS = (5, 10, 15, 20, 30)
BOTTOM_LOOKBACK_PERIODS = (20, 60, 120)
BOTTOM_CONFIRM_PERIODS = (2, 3, 5)
FEATURE_SCHEMA_VERSION = 2
ENTRY_PATTERN = re.compile(
    r"^(?:(sh)\\lday\\sh((?:600|601|603|605|688|689)\d{3})|(sz)\\lday\\sz((?:000|001|002|003|300|301)\d{3})|(bj)\\lday\\bj((?:43|83|87|92)\d{4}))\.day$",
    re.IGNORECASE,
)
DAY_DTYPE = np.dtype(
    [
        ("date", "<i4"),
        ("open", "<i4"),
        ("high", "<i4"),
        ("low", "<i4"),
        ("close", "<i4"),
        ("amount", "<f4"),
        ("volume", "<i4"),
        ("reserved", "<i4"),
    ]
)


class ImportRequest(BaseModel):
    zipPath: str | None = None


class BacktestRequest(BaseModel):
    params: dict[str, Any]
    startDate: str = "2018-01-01"
    endDate: str = "2099-12-31"
    detailed: bool = True


class OptimizeRequest(BaseModel):
    jobs: list[BacktestRequest]


class OptimizationJobRequest(BaseModel):
    jobs: list[BacktestRequest]
    metric: str = "calmar"
    context: dict[str, Any] = Field(default_factory=dict)


class PresetSaveRequest(BaseModel):
    name: str
    params: dict[str, Any]


class HistorySaveRequest(BaseModel):
    mode: str
    source: str
    startDate: str | None = None
    endDate: str | None = None
    params: dict[str, Any]
    metrics: dict[str, Any]
    result: dict[str, Any]
    summary: dict[str, Any] | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    configure_logging()
    backfilled = backfill_optimization_contexts()
    if backfilled:
        logger.info("已为 %s 个旧优化任务补全候选参数", backfilled)
    recovered = recover_optimization_jobs()
    if recovered:
        logger.warning("服务启动时恢复了 %s 个优化任务", recovered)
    ensure_optimization_worker()
    yield


app = FastAPI(title="A股策略实验室本地数据服务", version="0.4.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
)

import_state: dict[str, Any] = {
    "running": False,
    "progress": 0.0,
    "message": "",
    "error": "",
}
import_lock = threading.Lock()
calculation_lock = threading.Lock()
optimization_worker_lock = threading.Lock()
optimization_wakeup = threading.Event()
logger = logging.getLogger("a_share_lab")


def configure_logging() -> None:
    if logger.handlers:
        return
    log_dir = ROOT / "data" / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        log_dir / "backend.log",
        maxBytes=5 * 1024 * 1024,
        backupCount=4,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(threadName)s %(message)s"))
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    logger.propagate = False


def date_text(value: int) -> str:
    raw = f"{int(value):08d}"
    return f"{raw[:4]}-{raw[4:6]}-{raw[6:8]}"


def date_int(value: str) -> int:
    return int(value.replace("-", "")[:8])


def matching_entry(path: str) -> tuple[str, str] | None:
    match = ENTRY_PATTERN.match(path.replace("/", "\\"))
    if not match:
        return None
    if match.group(1):
        return "SH", match.group(2)
    if match.group(3):
        return "SZ", match.group(4)
    return "BJ", match.group(6)


def limit_rate(market: str, code: str, dates: np.ndarray) -> np.ndarray:
    if market == "BJ":
        return np.full(len(dates), 30.0)
    if market == "SH" and code.startswith(("688", "689")):
        return np.full(len(dates), 20.0)
    if market == "SZ" and code.startswith(("300", "301")):
        return np.where(dates >= 20200824, 20.0, 10.0)
    return np.full(len(dates), 10.0)


def parse_entry(entry: zipfile.ZipExtFile, market: str, code: str) -> pd.DataFrame:
    raw = entry.read()
    if len(raw) < 32 or len(raw) % 32:
        return pd.DataFrame()
    values = np.frombuffer(raw, dtype=DAY_DTYPE)
    dates = values["date"].astype(np.int32)
    opens = values["open"].astype(np.float64) / 100.0
    highs = values["high"].astype(np.float64) / 100.0
    lows = values["low"].astype(np.float64) / 100.0
    closes = values["close"].astype(np.float64) / 100.0
    volumes = values["volume"].astype(np.int64)
    amounts = values["amount"].astype(np.float64)
    valid = (
        (dates >= 19900101)
        & (dates <= 20991231)
        & (opens > 0)
        & (highs > 0)
        & (lows > 0)
        & (closes > 0)
        & (volumes >= 0)
    )
    if not valid.any():
        return pd.DataFrame()
    dates, opens, highs, lows, closes, volumes, amounts = (
        item[valid] for item in (dates, opens, highs, lows, closes, volumes, amounts)
    )
    frame = pd.DataFrame(
        {
            "date": dates,
            "symbol": f"{code}.{market}",
            "market": market,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": volumes,
            "amount": amounts,
        }
    )
    previous_close = frame["close"].shift(1)
    frame["gain_pct"] = (frame["close"] / previous_close - 1.0) * 100.0
    frame["efficiency"] = (frame["close"] - frame["open"]) / frame["volume"].clip(lower=1)
    for period in VOLUME_PERIODS:
        frame[f"vma{period}"] = frame["volume"].rolling(period).mean().shift(1)
    for period in EFFICIENCY_PERIODS:
        frame[f"effmax{period}"] = frame["efficiency"].rolling(period).max().shift(1)
    for period in EMA_PERIODS:
        frame[f"ema{period}"] = frame["close"].ewm(span=period, adjust=False).mean()
    for period in BOTTOM_LOOKBACK_PERIODS:
        frame[f"prior_high{period}"] = frame["high"].rolling(period).max().shift(1)
    for period in BOTTOM_CONFIRM_PERIODS:
        frame[f"prior_close_high{period}"] = frame["close"].rolling(period).max().shift(1)
    rates = limit_rate(market, code, frame["date"].to_numpy())
    gains = frame["gain_pct"].to_numpy()
    frame["limit_up"] = gains >= rates - 0.2
    frame["limit_down"] = gains <= -rates + 0.2
    one_price = (
        np.isclose(frame["open"], frame["high"])
        & np.isclose(frame["high"], frame["low"])
        & np.isclose(frame["low"], frame["close"])
    )
    frame["can_buy"] = ~(one_price & frame["limit_up"])
    frame["can_sell"] = ~(one_price & frame["limit_down"])
    return frame


def write_batch(connection: duckdb.DuckDBPyConnection, frames: list[pd.DataFrame], first: bool) -> bool:
    if not frames:
        return first
    batch = pd.concat(frames, ignore_index=True)
    connection.register("import_batch", batch)
    if first:
        connection.execute("CREATE TABLE daily AS SELECT * FROM import_batch")
        first = False
    else:
        connection.execute("INSERT INTO daily SELECT * FROM import_batch")
    connection.unregister("import_batch")
    return first


def import_zip(zip_path: Path) -> dict[str, Any]:
    if not zip_path.exists():
        raise FileNotFoundError(f"找不到数据包：{zip_path}")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if TEMP_DB_PATH.exists():
        TEMP_DB_PATH.unlink()
    connection = duckdb.connect(str(TEMP_DB_PATH))
    started = time.time()
    first_batch = True
    frames: list[pd.DataFrame] = []
    buffered_rows = 0
    symbols = 0
    try:
        connection.execute("PRAGMA threads=4")
        connection.execute("BEGIN TRANSACTION")
        with zipfile.ZipFile(zip_path) as archive:
            selected = [(entry, matching_entry(entry.filename)) for entry in archive.infolist()]
            selected = [(entry, match) for entry, match in selected if match]
            total = len(selected)
            for index, (entry, match) in enumerate(selected, start=1):
                assert match is not None
                market, code = match
                with archive.open(entry) as stream:
                    frame = parse_entry(stream, market, code)
                if frame.empty:
                    continue
                frames.append(frame)
                buffered_rows += len(frame)
                symbols += 1
                if buffered_rows >= 220_000:
                    first_batch = write_batch(connection, frames, first_batch)
                    frames.clear()
                    buffered_rows = 0
                if index % 20 == 0 or index == total:
                    import_state.update(
                        progress=index / max(total, 1) * 100,
                        message=f"正在解析 {index}/{total} 个A股日线文件",
                    )
            first_batch = write_batch(connection, frames, first_batch)
        if first_batch:
            raise RuntimeError("数据包中没有识别到A股日线文件")
        connection.execute("COMMIT")
        import_state.update(progress=97.0, message="正在建立日期和代码索引")
        connection.execute("CREATE INDEX daily_date_idx ON daily(date)")
        connection.execute("CREATE INDEX daily_symbol_date_idx ON daily(symbol, date)")
        connection.execute(
            "CREATE TABLE calendar AS "
            "SELECT date, CAST(row_number() OVER (ORDER BY date) AS INTEGER) AS idx "
            "FROM (SELECT DISTINCT date FROM daily)"
        )
        connection.execute("CREATE UNIQUE INDEX calendar_date_idx ON calendar(date)")
        summary = connection.execute(
            "SELECT count(*) AS row_count, count(DISTINCT symbol) AS symbol_count, min(date) AS min_date, max(date) AS max_date FROM daily"
        ).fetchone()
        connection.execute(
            "CREATE TABLE metadata(key VARCHAR PRIMARY KEY, value VARCHAR)"
        )
        metadata = {
            "zip_path": str(zip_path.resolve()),
            "zip_size": str(zip_path.stat().st_size),
            "zip_mtime": str(zip_path.stat().st_mtime_ns),
            "imported_at": datetime.now().isoformat(timespec="seconds"),
            "rows": str(summary[0]),
            "symbols": str(summary[1]),
            "min_date": str(summary[2]),
            "max_date": str(summary[3]),
            "elapsed_seconds": f"{time.time() - started:.2f}",
            "feature_schema_version": str(FEATURE_SCHEMA_VERSION),
        }
        connection.executemany("INSERT INTO metadata VALUES (?, ?)", metadata.items())
        connection.execute("CHECKPOINT")
        connection.close()
        if DB_PATH.exists():
            DB_PATH.unlink()
        shutil.move(str(TEMP_DB_PATH), str(DB_PATH))
        return metadata
    except Exception:
        try:
            connection.execute("ROLLBACK")
        except Exception:
            pass
        connection.close()
        if TEMP_DB_PATH.exists():
            TEMP_DB_PATH.unlink()
        raise


def metadata_status() -> dict[str, Any]:
    zip_path = Path(os.environ.get("TDX_ZIP_PATH", str(DEFAULT_ZIP)))
    base = {
        "service": "ready",
        "zipPath": str(zip_path),
        "zipExists": zip_path.exists(),
        "zipSizeMb": round(zip_path.stat().st_size / 1024 / 1024, 2) if zip_path.exists() else 0,
        "databaseExists": DB_PATH.exists(),
        "bottomFeaturesReady": False,
        "import": dict(import_state),
        "warnings": [
            "该日线包不包含历史ST名称，TDX模式暂不执行ST过滤。",
            "涨跌停和一字板可由价格近似判断，但不等同于逐笔成交队列。",
            "该数据包不包含历史市值，启用市值筛选时将拒绝运行。",
        ],
    }
    if not DB_PATH.exists():
        return base
    connection = duckdb.connect(str(DB_PATH), read_only=True)
    try:
        values = dict(connection.execute("SELECT key, value FROM metadata").fetchall())
        return {
            **base,
            "rows": int(values.get("rows", 0)),
            "symbols": int(values.get("symbols", 0)),
            "minDate": date_text(int(values["min_date"])),
            "maxDate": date_text(int(values["max_date"])),
            "importedAt": values.get("imported_at", ""),
            "elapsedSeconds": float(values.get("elapsed_seconds", 0)),
            "bottomFeaturesReady": int(values.get("feature_schema_version", 0)) >= FEATURE_SCHEMA_VERSION,
        }
    finally:
        connection.close()


def sql_feature_columns(
    params: dict[str, Any],
) -> tuple[str, str | None, tuple[str, str, str] | None, tuple[str, str] | None]:
    volume_column = None
    if params.get("volumeEnabled"):
        window = int(params.get("volumeWindow", 5))
        if window not in VOLUME_PERIODS:
            raise ValueError(f"TDX真实数据模式的成交量均线仅支持：{VOLUME_PERIODS}")
        volume_column = f"vma{window}"
    efficiency_column = None
    if params.get("efficiencyEnabled"):
        lookback = int(params.get("efficiencyLookback", 15))
        if lookback not in EFFICIENCY_PERIODS:
            raise ValueError(f"TDX真实数据模式的效率回看仅支持：{EFFICIENCY_PERIODS}")
        efficiency_column = f"effmax{lookback}"
    ema_columns = None
    if params.get("emaEnabled"):
        periods = tuple(int(params.get(key)) for key in ("emaShort", "emaMedium", "emaLong"))
        if any(period not in EMA_PERIODS for period in periods):
            raise ValueError(f"TDX真实数据模式的EMA周期仅支持：{EMA_PERIODS}")
        ema_columns = tuple(f"ema{period}" for period in periods)
    bottom_columns = None
    if params.get("bottomEnabled"):
        lookback = int(params.get("bottomLookback", 60))
        confirm_days = int(params.get("bottomConfirmDays", 3))
        drawdown = float(params.get("bottomDrawdownPct", 20))
        if lookback not in BOTTOM_LOOKBACK_PERIODS:
            raise ValueError(f"TDX真实数据模式的反转回撤观察期仅支持：{BOTTOM_LOOKBACK_PERIODS}")
        if confirm_days not in BOTTOM_CONFIRM_PERIODS:
            raise ValueError(f"TDX真实数据模式的反转确认突破仅支持：{BOTTOM_CONFIRM_PERIODS}")
        if not 0 < drawdown < 100:
            raise ValueError("反转过滤的最小回撤必须大于0且小于100%")
        bottom_columns = (f"prior_high{lookback}", f"prior_close_high{confirm_days}")
    return volume_column or "", efficiency_column, ema_columns, bottom_columns


def fetch_candidates(
    connection: duckdb.DuckDBPyConnection,
    params: dict[str, Any],
    start_date: int,
    end_date: int,
) -> pd.DataFrame:
    if params.get("marketCapEnabled"):
        raise ValueError("当前TDX日线包不包含历史市值，请先关闭市值筛选。")
    volume_column, efficiency_column, ema_columns, bottom_columns = sql_feature_columns(params)
    if bottom_columns:
        available_columns = {str(row[1]) for row in connection.execute("PRAGMA table_info('daily')").fetchall()}
        if any(column not in available_columns for column in bottom_columns):
            raise ValueError("当前TDX数据库缺少反转过滤特征，请在页面重新导入 hsjday.zip 后再运行。")
    conditions = [
        "d.date BETWEEN ? AND ?",
        "d.close BETWEEN ? AND ?",
        "d.gain_pct BETWEEN ? AND ?",
    ]
    arguments: list[Any] = [
        start_date,
        end_date,
        float(params.get("priceMin", 3)),
        float(params.get("priceMax", 100)),
        float(params.get("gainMinPct", 3)),
        float(params.get("gainMaxPct", 15)),
    ]
    if params.get("excludeLimitUp", True):
        conditions.append("NOT d.limit_up")
    if volume_column:
        conditions.append(f"d.{volume_column} IS NOT NULL AND d.volume < d.{volume_column} * ?")
        arguments.append(float(params.get("volumeRatio", 0.67)))
    if efficiency_column:
        conditions.append(f"d.{efficiency_column} IS NOT NULL AND d.efficiency > d.{efficiency_column}")
    if ema_columns:
        short, medium, long = ema_columns
        conditions.extend([f"d.{short} > d.{medium}", f"d.{medium} > d.{long}", f"d.close > d.{short}"])
    if bottom_columns:
        prior_high, prior_close_high = bottom_columns
        conditions.extend(
            [
                f"d.{prior_high} IS NOT NULL",
                f"d.{prior_close_high} IS NOT NULL",
                f"d.close <= d.{prior_high} * (1 - ? / 100.0)",
                f"d.close > d.{prior_close_high}",
            ]
        )
        arguments.append(float(params.get("bottomDrawdownPct", 20)))
    limit = int(params.get("maxDailyEntries", 5))
    rank_condition = "TRUE" if limit <= 0 else f"signal_rank <= {limit}"
    holding_days = max(1, int(params.get("holdingDays", 1)))
    sql = f"""
        WITH ranked AS (
            SELECT d.date AS signal_date, d.symbol, d.amount,
                   row_number() OVER (PARTITION BY d.date ORDER BY d.amount DESC, d.symbol) AS signal_rank
            FROM daily d
            WHERE {' AND '.join(conditions)}
        ), signals AS (
            SELECT * FROM ranked WHERE {rank_condition}
        ), entries AS (
            SELECT s.signal_date, s.symbol, s.signal_rank,
                   ce.date AS entry_date, ce.idx AS entry_idx,
                   e.open AS raw_entry_open
            FROM signals s
            JOIN calendar cs ON cs.date = s.signal_date
            JOIN calendar ce ON ce.idx = cs.idx + 1
            JOIN daily e ON e.symbol = s.symbol AND e.date = ce.date AND e.can_buy
        )
        SELECT e.signal_date, e.symbol, e.signal_rank,
               e.entry_date, e.entry_idx, e.raw_entry_open,
               x.exit_date, x.exit_idx, x.raw_exit_open
        FROM entries e
        LEFT JOIN LATERAL (
            SELECT d.date AS exit_date, c.idx AS exit_idx, d.open AS raw_exit_open
            FROM calendar c
            JOIN daily d ON d.date = c.date AND d.symbol = e.symbol
            WHERE c.idx >= e.entry_idx + {holding_days} AND d.can_sell
            ORDER BY c.idx
            LIMIT 1
        ) x ON TRUE
        ORDER BY e.entry_date, e.signal_rank, e.symbol
    """
    return connection.execute(sql, arguments).fetchdf()


def commission(value: float, rate: float, minimum: float) -> float:
    return max(value * rate, minimum) if value > 0 else 0.0


def calculate_metrics(
    initial_capital: float,
    equity_curve: list[dict[str, Any]],
    trades: list[dict[str, Any]],
    signal_count: int,
    skipped_entries: int,
) -> dict[str, Any]:
    final_equity = equity_curve[-1]["equity"] if equity_curve else initial_capital
    total_return = final_equity / initial_capital - 1.0
    if len(equity_curve) > 1:
        start = datetime.strptime(equity_curve[0]["date"], "%Y-%m-%d")
        end = datetime.strptime(equity_curve[-1]["date"], "%Y-%m-%d")
        years = max((end - start).days / 365.25, 1 / 365.25)
    else:
        years = 1 / 365.25
    annualized = max(final_equity, 0.01) / initial_capital
    annualized = annualized ** (1 / years) - 1
    drawdowns = [point["drawdownPct"] / 100 for point in equity_curve]
    max_drawdown = min(drawdowns, default=0.0)
    returns = []
    for previous, current in zip(equity_curve, equity_curve[1:]):
        returns.append(current["equity"] / previous["equity"] - 1 if previous["equity"] > 0 else 0)
    if len(returns) > 1 and np.std(returns, ddof=1) > 0:
        sharpe = float(np.mean(returns) / np.std(returns, ddof=1) * math.sqrt(252))
    else:
        sharpe = 0.0
    wins = [trade for trade in trades if trade["pnl"] > 0]
    gross_profit = sum(trade["pnl"] for trade in wins)
    gross_loss = abs(sum(trade["pnl"] for trade in trades if trade["pnl"] < 0))
    return {
        "totalReturnPct": total_return * 100,
        "annualizedReturnPct": annualized * 100,
        "maxDrawdownPct": max_drawdown * 100,
        "sharpe": sharpe,
        "calmar": annualized / abs(max_drawdown) if max_drawdown < 0 else (99 if annualized > 0 else 0),
        "winRatePct": len(wins) / len(trades) * 100 if trades else 0,
        "profitFactor": gross_profit / gross_loss if gross_loss else (99 if gross_profit else 0),
        "tradeCount": len(trades),
        "signalCount": signal_count,
        "skippedEntries": skipped_entries,
        "finalEquity": final_equity,
    }


def run_backtest(request: BacktestRequest) -> dict[str, Any]:
    if not DB_PATH.exists():
        raise ValueError("TDX数据尚未导入。")
    params = request.params
    connection = duckdb.connect(str(DB_PATH), read_only=True)
    try:
        candidates = fetch_candidates(connection, params, date_int(request.startDate), date_int(request.endDate))
        initial = float(params.get("initialCapital", 1_000_000))
        max_positions = max(1, int(params.get("maxPositions", 10)))
        commission_rate = float(params.get("commissionRate", 0.00025))
        minimum_commission = float(params.get("minimumCommission", 5))
        stamp_rate = float(params.get("stampDutyRate", 0.0005))
        slip = float(params.get("slippageBps", 10)) / 10_000
        cash = initial
        positions: dict[str, dict[str, Any]] = {}
        trades: list[dict[str, Any]] = []
        skipped = 0
        by_entry: dict[int, list[dict[str, Any]]] = defaultdict(list)
        by_exit: dict[int, list[str]] = defaultdict(list)
        for row in candidates.to_dict("records"):
            if pd.isna(row.get("exit_idx")):
                continue
            row["entry_idx"] = int(row["entry_idx"])
            row["exit_idx"] = int(row["exit_idx"])
            by_entry[row["entry_idx"]].append(row)
        all_indices = sorted(set(by_entry) | set(int(value) for value in candidates["exit_idx"].dropna().tolist()))
        for index in all_indices:
            for symbol in list(by_exit.get(index, [])):
                position = positions.get(symbol)
                if not position:
                    continue
                exit_price = position["raw_exit_open"] * (1 - slip)
                gross = position["quantity"] * exit_price
                exit_fee = commission(gross, commission_rate, minimum_commission) + gross * stamp_rate
                cash += gross - exit_fee
                entry_value = position["quantity"] * position["entry_price"]
                pnl = gross - exit_fee - entry_value - position["entry_fee"]
                trades.append(
                    {
                        "symbol": symbol,
                        "signalDate": date_text(position["signal_date"]),
                        "entryDate": date_text(position["entry_date"]),
                        "exitDate": date_text(position["exit_date"]),
                        "entryPrice": position["entry_price"],
                        "exitPrice": exit_price,
                        "quantity": position["quantity"],
                        "entryFee": position["entry_fee"],
                        "exitFee": exit_fee,
                        "pnl": pnl,
                        "returnPct": pnl / (entry_value + position["entry_fee"]) * 100,
                        "holdingDays": position["exit_idx"] - position["entry_idx"],
                        "entryIndex": position["entry_idx"],
                        "exitIndex": position["exit_idx"],
                    }
                )
                positions.pop(symbol, None)
            for candidate in by_entry.get(index, []):
                symbol = candidate["symbol"]
                if len(positions) >= max_positions or symbol in positions:
                    skipped += 1
                    continue
                book_value = sum(position["quantity"] * position["entry_price"] for position in positions.values())
                current_equity = cash + book_value
                target = min(cash, current_equity / max_positions)
                entry_price = float(candidate["raw_entry_open"]) * (1 + slip)
                quantity = math.floor(target / entry_price / 100) * 100
                entry_value = quantity * entry_price
                entry_fee = commission(entry_value, commission_rate, minimum_commission)
                while quantity >= 100 and entry_value + entry_fee > cash:
                    quantity -= 100
                    entry_value = quantity * entry_price
                    entry_fee = commission(entry_value, commission_rate, minimum_commission)
                if quantity < 100:
                    skipped += 1
                    continue
                cash -= entry_value + entry_fee
                position = {
                    **candidate,
                    "entry_price": entry_price,
                    "entry_fee": entry_fee,
                    "quantity": quantity,
                }
                positions[symbol] = position
                by_exit[position["exit_idx"]].append(symbol)

        equity_curve: list[dict[str, Any]] = []
        if trades:
            holdings = pd.DataFrame(
                [
                    {
                        "trade_id": trade_id,
                        "symbol": trade["symbol"],
                        "entry_idx": trade["entryIndex"],
                        "exit_idx": trade["exitIndex"],
                        "quantity": trade["quantity"],
                        "entry_price": trade["entryPrice"],
                    }
                    for trade_id, trade in enumerate(trades)
                ]
            )
            connection.register("held_trades", holdings)
            marks = connection.execute(
                """
                SELECT h.trade_id, c.idx, c.date, d.close, h.quantity, h.entry_price
                FROM held_trades h
                JOIN calendar c ON c.idx BETWEEN h.entry_idx AND h.exit_idx - 1
                LEFT JOIN daily d ON d.symbol = h.symbol AND d.date = c.date
                ORDER BY h.trade_id, c.idx
                """
            ).fetchdf()
            connection.unregister("held_trades")
            position_values: dict[int, float] = defaultdict(float)
            for _, group in marks.groupby("trade_id", sort=False):
                last = float(group.iloc[0]["entry_price"])
                quantity = int(group.iloc[0]["quantity"])
                for row in group.itertuples(index=False):
                    if not pd.isna(row.close):
                        last = float(row.close)
                    position_values[int(row.idx)] += quantity * last
            cash_changes: dict[int, float] = defaultdict(float)
            for trade in trades:
                buy = trade["quantity"] * trade["entryPrice"] + trade["entryFee"]
                sell = trade["quantity"] * trade["exitPrice"] - trade["exitFee"]
                cash_changes[trade["entryIndex"]] -= buy
                cash_changes[trade["exitIndex"]] += sell
            min_idx = min(trade["entryIndex"] for trade in trades)
            max_idx = max(trade["exitIndex"] for trade in trades)
            calendar = connection.execute(
                "SELECT idx, date FROM calendar WHERE idx BETWEEN ? AND ? ORDER BY idx",
                [min_idx, max_idx],
            ).fetchall()
            running_cash = initial
            peak = initial
            for idx, day in calendar:
                running_cash += cash_changes.get(int(idx), 0.0)
                equity = running_cash + position_values.get(int(idx), 0.0)
                peak = max(peak, equity)
                equity_curve.append(
                    {
                        "date": date_text(int(day)),
                        "equity": equity,
                        "drawdownPct": (equity / peak - 1) * 100 if peak else 0,
                    }
                )
        metrics = calculate_metrics(initial, equity_curve, trades, len(candidates), skipped)
        for trade in trades:
            trade.pop("entryIndex", None)
            trade.pop("exitIndex", None)
        return {
            "params": params,
            "metrics": metrics,
            "trades": trades if request.detailed else [],
            "equityCurve": equity_curve if request.detailed else [],
            "source": "TDX",
            "startDate": request.startDate,
            "endDate": request.endDate,
            "warnings": ["TDX日线包没有历史ST名称，本次未执行ST过滤。"],
        }
    finally:
        connection.close()


def run_backtest_with_retries(
    request: BacktestRequest,
    max_attempts: int = 3,
) -> tuple[dict[str, Any] | None, str | None, int, float]:
    started = time.time()
    for attempt in range(1, max_attempts + 1):
        try:
            with calculation_lock:
                result = run_backtest(request)
            return result, None, attempt, time.time() - started
        except ValueError as exc:
            return None, str(exc), attempt, time.time() - started
        except Exception as exc:
            logger.exception("优化组合第%s次执行失败", attempt)
            if attempt >= max_attempts:
                return None, f"{type(exc).__name__}: {exc}", attempt, time.time() - started
            time.sleep(0.5 * (2 ** (attempt - 1)))
    return None, "未知的优化执行错误", max_attempts, time.time() - started


def persist_optimization_history(job_id: str) -> None:
    job = get_optimization_job(job_id, include_results=True, include_requests=True)
    if job.get("historyId") or not job.get("results"):
        return
    requests = job.get("requests") or []
    first_request = requests[0] if requests else {}
    best = job["results"][0]
    context = job.get("context") or {}
    saved = save_history(
        mode="optimization",
        source="tdx",
        start_date=first_request.get("startDate"),
        end_date=first_request.get("endDate"),
        params=best["params"],
        metrics=best["metrics"],
        result={
            "results": job["results"],
            "metric": job["metric"],
            "combinationCount": job["totalCount"],
            "jobId": job_id,
            "status": job["status"],
            "context": context,
        },
        summary={
            "dataName": "TDX沪深京真实日线",
            "metric": job["metric"],
            "combinationCount": job["totalCount"],
            "completedCount": job["successCount"],
            "failedCount": job["failedCount"],
            "jobId": job_id,
            "status": job["status"],
            "context": context,
        },
    )
    attach_history_to_optimization_job(job_id, int(saved["id"]))


def process_optimization_job(job: dict[str, Any]) -> None:
    job_id = str(job["id"])
    requests = job.get("requests") or []
    completed_indices = set(int(value) for value in job.get("completedIndices", []))
    logger.info(
        "开始优化任务 %s：总计%s组，已完成%s组",
        job_id,
        len(requests),
        len(completed_indices),
    )
    try:
        for index, request_data in enumerate(requests):
            if index in completed_indices:
                continue
            if optimization_cancel_requested(job_id):
                finish_optimization_job(job_id, "cancelled", "用户取消任务")
                persist_optimization_history(job_id)
                logger.info("优化任务 %s 已取消", job_id)
                return
            request = BacktestRequest.model_validate(request_data)
            result, error, attempts, elapsed = run_backtest_with_retries(request)
            record_optimization_result(
                job_id,
                index,
                result=result,
                error=error,
                attempts=attempts,
                elapsed_seconds=elapsed,
            )
            if error:
                logger.error("优化任务 %s 组合 %s 失败：%s", job_id, index, error)
            elif (index + 1) % 10 == 0 or index + 1 == len(requests):
                logger.info("优化任务 %s 进度 %s/%s", job_id, index + 1, len(requests))

        final = get_optimization_job(job_id)
        if final["successCount"] == 0 and final["failedCount"] > 0:
            finish_optimization_job(job_id, "failed", "全部参数组合均执行失败")
        else:
            message = f"{final['failedCount']}组失败" if final["failedCount"] else ""
            finish_optimization_job(job_id, "completed", message)
        persist_optimization_history(job_id)
        logger.info(
            "优化任务 %s 完成：成功%s组，失败%s组",
            job_id,
            final["successCount"],
            final["failedCount"],
        )
    except Exception as exc:
        logger.exception("优化任务 %s 异常终止", job_id)
        finish_optimization_job(job_id, "failed", f"{type(exc).__name__}: {exc}")
        try:
            persist_optimization_history(job_id)
        except Exception:
            logger.exception("优化任务 %s 的部分结果保存失败", job_id)


def optimization_worker_loop() -> None:
    while True:
        job = claim_next_optimization_job()
        if job is None:
            optimization_wakeup.clear()
            optimization_wakeup.wait(timeout=2.0)
            continue
        process_optimization_job(job)


optimization_worker: threading.Thread | None = None


def ensure_optimization_worker() -> None:
    global optimization_worker
    with optimization_worker_lock:
        if optimization_worker and optimization_worker.is_alive():
            optimization_wakeup.set()
            return
        optimization_worker = threading.Thread(
            target=optimization_worker_loop,
            name="optimization-worker",
            daemon=True,
        )
        optimization_worker.start()
        optimization_wakeup.set()


def background_import(path: Path) -> None:
    with import_lock:
        import_state.update(running=True, progress=0.0, message="准备读取数据包", error="")
        try:
            import_zip(path)
            import_state.update(running=False, progress=100.0, message="导入完成", error="")
        except Exception as exc:
            import_state.update(running=False, message="导入失败", error=str(exc))


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/presets")
def presets() -> dict[str, Any]:
    return {"items": list_presets()}


@app.post("/api/presets")
def create_or_update_preset(request: PresetSaveRequest) -> dict[str, Any]:
    try:
        return save_preset(request.name, request.params)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/presets/{preset_id}")
def remove_preset(preset_id: int) -> dict[str, bool]:
    if not delete_preset(preset_id):
        raise HTTPException(status_code=404, detail="找不到参数预设")
    return {"deleted": True}


@app.get("/api/history")
def history(limit: int = 100) -> dict[str, Any]:
    return {"items": list_history(limit)}


@app.get("/api/history/{history_id}")
def history_detail(history_id: int) -> dict[str, Any]:
    try:
        return get_history(history_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到回测历史") from exc


@app.post("/api/history")
def create_history(request: HistorySaveRequest) -> dict[str, Any]:
    try:
        return save_history(
            mode=request.mode,
            source=request.source,
            start_date=request.startDate,
            end_date=request.endDate,
            params=request.params,
            metrics=request.metrics,
            result=request.result,
            summary=request.summary,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/history/{history_id}")
def remove_history(history_id: int) -> dict[str, bool]:
    if not delete_history(history_id):
        raise HTTPException(status_code=404, detail="找不到回测历史")
    return {"deleted": True}


@app.get("/api/tdx/status")
def status() -> dict[str, Any]:
    return metadata_status()


@app.post("/api/tdx/optimization-jobs")
def start_optimization_job(request: OptimizationJobRequest) -> dict[str, Any]:
    try:
        job = create_optimization_job(
            [item.model_dump(mode="json") for item in request.jobs],
            request.metric,
            context=request.context,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    ensure_optimization_worker()
    logger.info("创建优化任务 %s，共%s组", job["id"], job["totalCount"])
    return job


@app.get("/api/tdx/optimization-jobs/active")
def active_optimization_job() -> dict[str, Any]:
    return {"job": get_active_optimization_job()}


@app.get("/api/tdx/optimization-jobs/{job_id}")
def optimization_job_status(job_id: str, includeResults: bool = False) -> dict[str, Any]:
    try:
        return get_optimization_job(job_id, include_results=includeResults)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到优化任务") from exc


@app.post("/api/tdx/optimization-jobs/{job_id}/cancel")
def cancel_optimization_job(job_id: str) -> dict[str, Any]:
    if not request_optimization_cancel(job_id):
        try:
            return get_optimization_job(job_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="找不到优化任务") from exc
    optimization_wakeup.set()
    return get_optimization_job(job_id)


@app.post("/api/tdx/import")
def start_import(request: ImportRequest) -> dict[str, Any]:
    if import_state["running"]:
        return {"started": False, "message": "导入正在进行中"}
    path = Path(request.zipPath or os.environ.get("TDX_ZIP_PATH", str(DEFAULT_ZIP)))
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"找不到数据包：{path}")
    threading.Thread(target=background_import, args=(path,), daemon=True).start()
    return {"started": True, "zipPath": str(path)}


@app.post("/api/tdx/backtest")
def backtest(request: BacktestRequest) -> dict[str, Any]:
    try:
        with calculation_lock:
            return run_backtest(request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/tdx/optimize")
def optimize(request: OptimizeRequest) -> dict[str, Any]:
    if len(request.jobs) > 25:
        raise HTTPException(status_code=400, detail="单批最多25组参数")
    results = []
    for job in request.jobs:
        job.detailed = False
        result, error, _, _ = run_backtest_with_retries(job)
        if error:
            raise HTTPException(status_code=400, detail=error)
        assert result is not None
        results.append(result)
    return {"results": results}


def main() -> None:
    configure_logging()
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["serve", "import", "status"])
    parser.add_argument("--zip", default=str(DEFAULT_ZIP))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args()
    if args.command == "import":
        import_state.update(running=True)
        print(import_zip(Path(args.zip)))
    elif args.command == "status":
        print(metadata_status())
    else:
        import uvicorn

        uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()

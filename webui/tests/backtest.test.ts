import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, booleanList, createParameterGrid, generateDemoData, parseMarketCsv, runBacktest } from "../lib/backtest.ts";
import type { MarketRow } from "../lib/backtest.ts";

function bottomScenario(priorHigh = 20, priorCloseSpike = false): MarketRow[] {
  const rows: MarketRow[] = [];
  for (let index = 0; index < 60; index += 1) {
    const date = new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
    rows.push({
      date,
      symbol: "000001",
      open: 10,
      high: priorHigh,
      low: 9.5,
      close: priorCloseSpike && index === 57 ? 12 : 10,
      volume: 1_000,
      amount: 10_000,
    });
  }
  rows.push({
    date: new Date(Date.UTC(2025, 0, 61)).toISOString().slice(0, 10),
    symbol: "000001",
    open: 10,
    high: 30,
    low: 9.8,
    close: 10.5,
    volume: 1_000,
    amount: 10_500,
  });
  rows.push({
    date: new Date(Date.UTC(2025, 0, 62)).toISOString().slice(0, 10),
    symbol: "000001",
    open: 10.6,
    high: 10.9,
    low: 10.4,
    close: 10.7,
    volume: 1_000,
    amount: 10_700,
  });
  rows.push({
    date: new Date(Date.UTC(2025, 0, 63)).toISOString().slice(0, 10),
    symbol: "000001",
    open: 11,
    high: 11.2,
    low: 10.8,
    close: 11.1,
    volume: 1_000,
    amount: 11_100,
  });
  return rows;
}

test("CSV parser accepts the documented minimum schema", () => {
  const rows = parseMarketCsv([
    "date,symbol,open,high,low,close,volume,amount",
    "2026-01-05,000001,10,10.8,9.9,10.5,1000000,10500000",
    "2026-01-06,000001,10.6,11,10.5,10.9,800000,8720000",
  ].join("\n"));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].symbol, "000001");
  assert.equal(rows[1].date, "2026-01-06");
});

test("holdingDays=1 exits no earlier than the next trading day", () => {
  const data = generateDemoData(12, 180);
  const result = runBacktest(data, {
    ...DEFAULT_PARAMS,
    gainMinPct: 0.5,
    gainMaxPct: 20,
    volumeEnabled: false,
    holdingDays: 1,
  });
  assert.ok(result.trades.length > 0);
  for (const trade of result.trades) {
    assert.ok(trade.exitDate > trade.entryDate);
    assert.equal(trade.holdingDays, 1);
  }
});

test("parameter grid returns the cartesian product", () => {
  const grid = createParameterGrid(DEFAULT_PARAMS, {
    priceMin: [3, 5],
    holdingDays: [1, 2, 3],
    volumeRatio: [0.6, 0.8],
  });
  assert.equal(grid.length, 12);
});

test("boolean candidates are parsed and disabled filters do not duplicate internal values", () => {
  assert.deepEqual(booleanList("1, 0"), [true, false]);
  assert.deepEqual(booleanList("开, 关"), [true, false]);
  const grid = createParameterGrid(DEFAULT_PARAMS, {
    volumeWindow: [5, 10],
    volumeRatio: [0.55, 0.67],
    volumeEnabled: [false, true],
  });
  assert.equal(grid.length, 5);
  assert.equal(grid.filter((params) => !params.volumeEnabled).length, 1);
  assert.equal(grid.filter((params) => params.volumeEnabled).length, 4);
});

test("reversal filter uses only prior bars and accepts a confirmed rebound", () => {
  const result = runBacktest(bottomScenario(), {
    ...DEFAULT_PARAMS,
    bottomEnabled: true,
    volumeEnabled: false,
    gainMinPct: 3,
    gainMaxPct: 15,
  });
  assert.equal(result.metrics.signalCount, 1);
  assert.equal(result.trades.length, 1);
});

test("reversal filter rejects a rebound that has not broken prior closes", () => {
  const result = runBacktest(bottomScenario(20, true), {
    ...DEFAULT_PARAMS,
    bottomEnabled: true,
    volumeEnabled: false,
    gainMinPct: 3,
    gainMaxPct: 15,
  });
  assert.equal(result.metrics.signalCount, 0);
});

test("signal-day high is excluded from the bottom drawdown window", () => {
  const result = runBacktest(bottomScenario(12), {
    ...DEFAULT_PARAMS,
    bottomEnabled: true,
    volumeEnabled: false,
    gainMinPct: 3,
    gainMaxPct: 15,
  });
  assert.equal(result.metrics.signalCount, 0);
});

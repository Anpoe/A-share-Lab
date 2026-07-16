import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, createParameterGrid, generateDemoData, parseMarketCsv, runBacktest } from "../lib/backtest.ts";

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

export type MarketRow = {
  date: string;
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  marketCapYi?: number;
  st?: boolean;
  limitUp?: boolean;
  suspended?: boolean;
  canBuy?: boolean;
  canSell?: boolean;
};

export type StrategyParams = {
  priceMin: number;
  priceMax: number;
  gainMinPct: number;
  gainMaxPct: number;
  marketCapEnabled: boolean;
  marketCapMinYi: number;
  marketCapMaxYi: number;
  excludeLimitUp: boolean;
  excludeSt: boolean;
  volumeEnabled: boolean;
  volumeWindow: number;
  volumeRatio: number;
  efficiencyEnabled: boolean;
  efficiencyLookback: number;
  emaEnabled: boolean;
  emaShort: number;
  emaMedium: number;
  emaLong: number;
  bottomEnabled: boolean;
  bottomLookback: number;
  bottomDrawdownPct: number;
  bottomConfirmDays: number;
  maxDailyEntries: number;
  maxPositions: number;
  holdingDays: number;
  initialCapital: number;
  commissionRate: number;
  minimumCommission: number;
  stampDutyRate: number;
  slippageBps: number;
};

export type Trade = {
  symbol: string;
  signalDate: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  entryFee: number;
  exitFee: number;
  pnl: number;
  returnPct: number;
  holdingDays: number;
};

export type EquityPoint = {
  date: string;
  equity: number;
  drawdownPct: number;
};

export type BacktestMetrics = {
  totalReturnPct: number;
  annualizedReturnPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  calmar: number;
  winRatePct: number;
  profitFactor: number;
  tradeCount: number;
  signalCount: number;
  skippedEntries: number;
  finalEquity: number;
};

export type BacktestResult = {
  params: StrategyParams;
  metrics: BacktestMetrics;
  trades: Trade[];
  equityCurve: EquityPoint[];
};

type FeatureRow = MarketRow & {
  gainPct: number;
  volumeMa: number | null;
  efficiency: number;
  priorEfficiencyMax: number | null;
  emaShortValue: number;
  emaMediumValue: number;
  emaLongValue: number;
  bottomPriorHigh: number | null;
  bottomPriorCloseHigh: number | null;
};

type Position = {
  symbol: string;
  signalDate: string;
  entryDate: string;
  entryIndex: number;
  targetExitIndex: number;
  entryPrice: number;
  quantity: number;
  entryFee: number;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_PARAMS: StrategyParams = {
  priceMin: 3,
  priceMax: 100,
  gainMinPct: 3,
  gainMaxPct: 15,
  marketCapEnabled: false,
  marketCapMinYi: 20,
  marketCapMaxYi: 5000,
  excludeLimitUp: true,
  excludeSt: true,
  volumeEnabled: true,
  volumeWindow: 5,
  volumeRatio: 0.67,
  efficiencyEnabled: false,
  efficiencyLookback: 15,
  emaEnabled: false,
  emaShort: 20,
  emaMedium: 50,
  emaLong: 100,
  bottomEnabled: false,
  bottomLookback: 60,
  bottomDrawdownPct: 20,
  bottomConfirmDays: 3,
  maxDailyEntries: 5,
  maxPositions: 10,
  holdingDays: 1,
  initialCapital: 1_000_000,
  commissionRate: 0.00025,
  minimumCommission: 5,
  stampDutyRate: 0.0005,
  slippageBps: 10,
};

export function normalizeStrategyParams(params: Partial<StrategyParams>): StrategyParams {
  return { ...DEFAULT_PARAMS, ...params };
}

function normalizeDate(value: string): string {
  const trimmed = value.trim();
  if (DATE_PATTERN.test(trimmed)) return trimmed;
  if (/^\d{8}$/.test(trimmed)) {
    return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function boolValue(value: string | undefined, fallback = false): boolean {
  if (value == null || value.trim() === "") return fallback;
  return ["1", "true", "yes", "y", "是"].includes(value.trim().toLowerCase());
}

function splitCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      values.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  values.push(current.trim());
  return values;
}

const COLUMN_ALIASES: Record<string, string[]> = {
  date: ["date", "trade_date", "日期", "交易日期"],
  symbol: ["symbol", "code", "ts_code", "证券代码", "股票代码", "代码"],
  open: ["open", "开盘", "开盘价"],
  high: ["high", "最高", "最高价"],
  low: ["low", "最低", "最低价"],
  close: ["close", "收盘", "收盘价"],
  volume: ["volume", "vol", "成交量"],
  amount: ["amount", "turnover", "成交额"],
  marketCapYi: ["market_cap_yi", "marketcapyi", "市值亿元", "总市值亿元"],
  st: ["st", "is_st", "是否st"],
  limitUp: ["limit_up", "is_limit_up", "涨停", "是否涨停"],
  suspended: ["suspended", "is_suspended", "停牌", "是否停牌"],
  canBuy: ["can_buy", "可买"],
  canSell: ["can_sell", "可卖"],
};

export function parseMarketCsv(text: string): MarketRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("CSV 至少需要表头和一行数据。 ");
  const headers = splitCsvLine(lines[0]).map((header) => header.trim().toLowerCase());
  const indexOf = (field: string) => {
    const aliases = COLUMN_ALIASES[field].map((alias) => alias.toLowerCase());
    return headers.findIndex((header) => aliases.includes(header));
  };
  const indexes = Object.fromEntries(Object.keys(COLUMN_ALIASES).map((key) => [key, indexOf(key)]));
  const required = ["date", "symbol", "open", "high", "low", "close", "volume"];
  const missing = required.filter((field) => indexes[field] < 0);
  if (missing.length) throw new Error(`CSV 缺少必要字段：${missing.join(", ")}`);

  const rows: MarketRow[] = [];
  for (let lineIndex = 1; lineIndex < lines.length; lineIndex += 1) {
    const cells = splitCsvLine(lines[lineIndex]);
    const get = (field: string) => (indexes[field] >= 0 ? cells[indexes[field]] : undefined);
    const date = normalizeDate(get("date") ?? "");
    const symbol = (get("symbol") ?? "").trim();
    const open = Number(get("open"));
    const high = Number(get("high"));
    const low = Number(get("low"));
    const close = Number(get("close"));
    const volume = Number(get("volume"));
    if (!date || !symbol || ![open, high, low, close, volume].every(Number.isFinite)) continue;
    const amountRaw = Number(get("amount"));
    const marketCapRaw = Number(get("marketCapYi"));
    rows.push({
      date,
      symbol,
      open,
      high,
      low,
      close,
      volume,
      amount: Number.isFinite(amountRaw) ? amountRaw : volume * close,
      marketCapYi: Number.isFinite(marketCapRaw) ? marketCapRaw : undefined,
      st: boolValue(get("st")),
      limitUp: boolValue(get("limitUp")),
      suspended: boolValue(get("suspended")),
      canBuy: indexes.canBuy >= 0 ? boolValue(get("canBuy"), true) : true,
      canSell: indexes.canSell >= 0 ? boolValue(get("canSell"), true) : true,
    });
  }
  if (!rows.length) throw new Error("没有解析到有效行情，请检查日期和数值列。 ");
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
}

function ema(previous: number | null, current: number, period: number): number {
  const alpha = 2 / (period + 1);
  return previous == null ? current : current * alpha + previous * (1 - alpha);
}

function buildFeatures(rows: MarketRow[], params: StrategyParams): FeatureRow[] {
  const bySymbol = new Map<string, MarketRow[]>();
  for (const row of rows) {
    const group = bySymbol.get(row.symbol) ?? [];
    group.push(row);
    bySymbol.set(row.symbol, group);
  }

  const result: FeatureRow[] = [];
  for (const symbolRows of bySymbol.values()) {
    symbolRows.sort((a, b) => a.date.localeCompare(b.date));
    let shortEma: number | null = null;
    let mediumEma: number | null = null;
    let longEma: number | null = null;
    const volumes: number[] = [];
    const efficiencies: number[] = [];
    const highs: number[] = [];
    const closes: number[] = [];
    let previousClose: number | null = null;

    for (const row of symbolRows) {
      const volumeSlice = volumes.slice(-params.volumeWindow);
      const volumeMa = volumeSlice.length === params.volumeWindow
        ? volumeSlice.reduce((sum, value) => sum + value, 0) / volumeSlice.length
        : null;
      const efficiency = (row.close - row.open) / Math.max(row.volume, 1);
      const efficiencySlice = efficiencies.slice(-params.efficiencyLookback);
      const priorEfficiencyMax = efficiencySlice.length === params.efficiencyLookback
        ? Math.max(...efficiencySlice)
        : null;
      shortEma = ema(shortEma, row.close, params.emaShort);
      mediumEma = ema(mediumEma, row.close, params.emaMedium);
      longEma = ema(longEma, row.close, params.emaLong);
      const bottomHighSlice = highs.slice(-params.bottomLookback);
      const bottomCloseSlice = closes.slice(-params.bottomConfirmDays);
      result.push({
        ...row,
        gainPct: previousClose == null ? 0 : (row.close / previousClose - 1) * 100,
        volumeMa,
        efficiency,
        priorEfficiencyMax,
        emaShortValue: shortEma,
        emaMediumValue: mediumEma,
        emaLongValue: longEma,
        bottomPriorHigh: bottomHighSlice.length === params.bottomLookback
          ? Math.max(...bottomHighSlice)
          : null,
        bottomPriorCloseHigh: bottomCloseSlice.length === params.bottomConfirmDays
          ? Math.max(...bottomCloseSlice)
          : null,
      });
      previousClose = row.close;
      volumes.push(row.volume);
      efficiencies.push(efficiency);
      highs.push(row.high);
      closes.push(row.close);
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
}

function isCandidate(row: FeatureRow, params: StrategyParams): boolean {
  if (row.suspended) return false;
  if (row.close < params.priceMin || row.close > params.priceMax) return false;
  if (row.gainPct < params.gainMinPct || row.gainPct > params.gainMaxPct) return false;
  if (params.excludeSt && row.st) return false;
  if (params.excludeLimitUp && row.limitUp) return false;
  if (params.marketCapEnabled) {
    if (row.marketCapYi == null) return false;
    if (row.marketCapYi < params.marketCapMinYi || row.marketCapYi > params.marketCapMaxYi) return false;
  }
  if (params.volumeEnabled && (row.volumeMa == null || row.volume >= row.volumeMa * params.volumeRatio)) return false;
  if (params.efficiencyEnabled && (row.priorEfficiencyMax == null || row.efficiency <= row.priorEfficiencyMax)) return false;
  if (
    params.emaEnabled
    && !(
      row.emaShortValue > row.emaMediumValue
      && row.emaMediumValue > row.emaLongValue
      && row.close > row.emaShortValue
    )
  ) return false;
  if (params.bottomEnabled) {
    if (row.bottomPriorHigh == null || row.bottomPriorCloseHigh == null) return false;
    const maximumBottomPrice = row.bottomPriorHigh * (1 - params.bottomDrawdownPct / 100);
    if (row.close > maximumBottomPrice || row.close <= row.bottomPriorCloseHigh) return false;
  }
  return true;
}

function fee(value: number, rate: number, minimum: number): number {
  return value <= 0 ? 0 : Math.max(value * rate, minimum);
}

function calculateMetrics(
  params: StrategyParams,
  equityCurve: EquityPoint[],
  trades: Trade[],
  signalCount: number,
  skippedEntries: number,
): BacktestMetrics {
  const finalEquity = equityCurve.at(-1)?.equity ?? params.initialCapital;
  const totalReturn = finalEquity / params.initialCapital - 1;
  const years = Math.max(equityCurve.length / 252, 1 / 252);
  const annualized = Math.pow(Math.max(finalEquity, 0.01) / params.initialCapital, 1 / years) - 1;
  const maxDrawdown = Math.min(...equityCurve.map((point) => point.drawdownPct / 100), 0);
  const dailyReturns = equityCurve.slice(1).map((point, index) => {
    const previous = equityCurve[index].equity;
    return previous > 0 ? point.equity / previous - 1 : 0;
  });
  const mean = dailyReturns.length
    ? dailyReturns.reduce((sum, value) => sum + value, 0) / dailyReturns.length
    : 0;
  const variance = dailyReturns.length > 1
    ? dailyReturns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (dailyReturns.length - 1)
    : 0;
  const sharpe = variance > 0 ? (mean / Math.sqrt(variance)) * Math.sqrt(252) : 0;
  const wins = trades.filter((trade) => trade.pnl > 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(trades.filter((trade) => trade.pnl < 0).reduce((sum, trade) => sum + trade.pnl, 0));
  return {
    totalReturnPct: totalReturn * 100,
    annualizedReturnPct: annualized * 100,
    maxDrawdownPct: maxDrawdown * 100,
    sharpe,
    calmar: maxDrawdown < 0 ? annualized / Math.abs(maxDrawdown) : annualized > 0 ? 99 : 0,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99 : 0,
    tradeCount: trades.length,
    signalCount,
    skippedEntries,
    finalEquity,
  };
}

export function validateParams(inputParams: StrategyParams): string[] {
  const params = normalizeStrategyParams(inputParams);
  const errors: string[] = [];
  if (params.priceMin < 0 || params.priceMin >= params.priceMax) errors.push("价格上限必须大于下限");
  if (params.gainMinPct >= params.gainMaxPct) errors.push("涨幅上限必须大于下限");
  if (params.volumeWindow < 2) errors.push("成交量均线周期至少为2");
  if (params.volumeRatio <= 0) errors.push("缩量系数必须大于0");
  if (params.efficiencyLookback < 2) errors.push("效率指标回看周期至少为2");
  if (params.emaEnabled && !(params.emaShort < params.emaMedium && params.emaMedium < params.emaLong)) {
    errors.push("EMA周期必须满足短期 < 中期 < 长期");
  }
  if (params.bottomEnabled && ![20, 60, 120].includes(params.bottomLookback)) {
    errors.push("反转过滤的回撤观察期仅支持20、60或120日");
  }
  if (params.bottomEnabled && (params.bottomDrawdownPct <= 0 || params.bottomDrawdownPct >= 100)) {
    errors.push("反转过滤的最小回撤必须大于0且小于100%");
  }
  if (params.bottomEnabled && ![2, 3, 5].includes(params.bottomConfirmDays)) {
    errors.push("反转过滤的确认突破仅支持2、3或5日");
  }
  if (params.maxPositions < 1) errors.push("最大持仓数至少为1");
  if (params.holdingDays < 1) errors.push("持有天数至少为1");
  if (params.initialCapital <= 0) errors.push("初始资金必须大于0");
  return errors;
}

export function runBacktest(rows: MarketRow[], inputParams: StrategyParams): BacktestResult {
  const params = normalizeStrategyParams(inputParams);
  const errors = validateParams(params);
  if (errors.length) throw new Error(errors.join("；"));
  const features = buildFeatures(rows, params);
  const dates = [...new Set(features.map((row) => row.date))].sort();
  const dateIndex = new Map(dates.map((date, index) => [date, index]));
  const byDate = new Map<string, Map<string, FeatureRow>>();
  for (const row of features) {
    const day = byDate.get(row.date) ?? new Map<string, FeatureRow>();
    day.set(row.symbol, row);
    byDate.set(row.date, day);
  }

  const candidatesByEntryDate = new Map<string, Array<{ row: FeatureRow; signalDate: string }>>();
  let signalCount = 0;
  for (const date of dates) {
    const currentIndex = dateIndex.get(date) ?? -1;
    const nextDate = dates[currentIndex + 1];
    if (!nextDate) continue;
    const allCandidates = [...(byDate.get(date)?.values() ?? [])]
      .filter((row) => isCandidate(row, params))
      .sort((a, b) => b.amount - a.amount);
    const candidates = params.maxDailyEntries > 0
      ? allCandidates.slice(0, params.maxDailyEntries)
      : allCandidates;
    signalCount += candidates.length;
    const existing = candidatesByEntryDate.get(nextDate) ?? [];
    existing.push(...candidates.map((row) => ({ row, signalDate: date })));
    candidatesByEntryDate.set(nextDate, existing);
  }

  let cash = params.initialCapital;
  let peakEquity = params.initialCapital;
  let skippedEntries = 0;
  const positions = new Map<string, Position>();
  const trades: Trade[] = [];
  const equityCurve: EquityPoint[] = [];
  const slip = params.slippageBps / 10_000;

  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index];
    const dayRows = byDate.get(date) ?? new Map<string, FeatureRow>();

    for (const [symbol, position] of [...positions.entries()]) {
      if (index < position.targetExitIndex) continue;
      const row = dayRows.get(symbol);
      if (!row || row.suspended || row.canSell === false || row.open <= 0) continue;
      const exitPrice = row.open * (1 - slip);
      const grossValue = position.quantity * exitPrice;
      const exitFee = fee(grossValue, params.commissionRate, params.minimumCommission)
        + grossValue * params.stampDutyRate;
      cash += grossValue - exitFee;
      const entryValue = position.quantity * position.entryPrice;
      const pnl = grossValue - exitFee - entryValue - position.entryFee;
      trades.push({
        symbol,
        signalDate: position.signalDate,
        entryDate: position.entryDate,
        exitDate: date,
        entryPrice: position.entryPrice,
        exitPrice,
        quantity: position.quantity,
        entryFee: position.entryFee,
        exitFee,
        pnl,
        returnPct: (pnl / (entryValue + position.entryFee)) * 100,
        holdingDays: index - position.entryIndex,
      });
      positions.delete(symbol);
    }

    const pending = candidatesByEntryDate.get(date) ?? [];
    for (const candidate of pending) {
      if (positions.size >= params.maxPositions) {
        skippedEntries += 1;
        continue;
      }
      if (positions.has(candidate.row.symbol)) continue;
      const row = dayRows.get(candidate.row.symbol);
      if (!row || row.suspended || row.canBuy === false || row.open <= 0) {
        skippedEntries += 1;
        continue;
      }
      const markedPositions = [...positions.values()].reduce((sum, position) => {
        const mark = dayRows.get(position.symbol)?.open ?? position.entryPrice;
        return sum + position.quantity * mark;
      }, 0);
      const currentEquity = cash + markedPositions;
      const targetValue = Math.min(cash, currentEquity / params.maxPositions);
      const entryPrice = row.open * (1 + slip);
      let quantity = Math.floor(targetValue / entryPrice / 100) * 100;
      let entryValue = quantity * entryPrice;
      let entryFee = fee(entryValue, params.commissionRate, params.minimumCommission);
      while (quantity >= 100 && entryValue + entryFee > cash) {
        quantity -= 100;
        entryValue = quantity * entryPrice;
        entryFee = fee(entryValue, params.commissionRate, params.minimumCommission);
      }
      if (quantity < 100) {
        skippedEntries += 1;
        continue;
      }
      cash -= entryValue + entryFee;
      positions.set(row.symbol, {
        symbol: row.symbol,
        signalDate: candidate.signalDate,
        entryDate: date,
        entryIndex: index,
        targetExitIndex: index + params.holdingDays,
        entryPrice,
        quantity,
        entryFee,
      });
    }

    const positionValue = [...positions.values()].reduce((sum, position) => {
      const mark = dayRows.get(position.symbol)?.close ?? position.entryPrice;
      return sum + position.quantity * mark;
    }, 0);
    const equity = cash + positionValue;
    peakEquity = Math.max(peakEquity, equity);
    equityCurve.push({
      date,
      equity,
      drawdownPct: peakEquity > 0 ? (equity / peakEquity - 1) * 100 : 0,
    });
  }

  const metrics = calculateMetrics(params, equityCurve, trades, signalCount, skippedEntries);
  return { params: { ...params }, metrics, trades, equityCurve };
}

export function generateDemoData(stockCount = 48, tradingDays = 360): MarketRow[] {
  let seed = 20260716;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const dates: string[] = [];
  const cursor = new Date("2024-01-02T00:00:00Z");
  while (dates.length < tradingDays) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const rows: MarketRow[] = [];
  for (let stockIndex = 0; stockIndex < stockCount; stockIndex += 1) {
    let close = 5 + random() * 55;
    let baseVolume = 800_000 + random() * 8_000_000;
    let trend = (random() - 0.45) * 0.0014;
    for (let dayIndex = 0; dayIndex < dates.length; dayIndex += 1) {
      if (dayIndex % 70 === 0) trend = (random() - 0.46) * 0.0018;
      const efficientMove = (dayIndex + stockIndex * 7) % 29 === 0;
      const shock = efficientMove ? 0.032 + random() * 0.038 : (random() - 0.49) * 0.038 + trend;
      const open = close * (1 + (random() - 0.5) * 0.012);
      const nextClose = Math.max(2.2, open * (1 + shock));
      const high = Math.max(open, nextClose) * (1 + random() * 0.012);
      const low = Math.min(open, nextClose) * (1 - random() * 0.012);
      baseVolume *= 0.98 + random() * 0.04;
      const volume = Math.max(100_000, baseVolume * (efficientMove ? 0.48 + random() * 0.12 : 0.72 + random() * 0.7));
      const gainPct = (nextClose / close - 1) * 100;
      rows.push({
        date: dates[dayIndex],
        symbol: `${stockIndex % 2 ? "60" : "00"}${String(stockIndex + 1).padStart(4, "0")}`,
        open: Number(open.toFixed(3)),
        high: Number(high.toFixed(3)),
        low: Number(low.toFixed(3)),
        close: Number(nextClose.toFixed(3)),
        volume: Math.round(volume),
        amount: volume * nextClose,
        marketCapYi: 18 + stockIndex * 7 + random() * 30,
        st: false,
        limitUp: gainPct >= 9.8,
        suspended: false,
        canBuy: true,
        canSell: true,
      });
      close = nextClose;
    }
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
}

export function numberList(value: string, integer = false): number[] {
  return [...new Set(value.split(/[，,\s]+/).map(Number).filter(Number.isFinite).map((item) => integer ? Math.round(item) : item))];
}

export function booleanList(value: string): boolean[] {
  const truthy = new Set(["开", "开启", "启用", "是", "true", "1", "on"]);
  const falsy = new Set(["关", "关闭", "停用", "否", "false", "0", "off"]);
  const parsed = value.split(/[，,\s]+/).map((item) => item.trim().toLowerCase()).flatMap((item) => {
    if (truthy.has(item)) return [true];
    if (falsy.has(item)) return [false];
    return [];
  });
  return [...new Set(parsed)];
}

export type OptimizationMetric = "calmar" | "annualizedReturnPct" | "totalReturnPct" | "sharpe" | "winRatePct";

export type SweepDefinition = {
  [Key in keyof StrategyParams]?: StrategyParams[Key][];
};

const SWEEP_DEPENDENCIES: Partial<Record<keyof StrategyParams, keyof StrategyParams>> = {
  marketCapMinYi: "marketCapEnabled",
  marketCapMaxYi: "marketCapEnabled",
  volumeWindow: "volumeEnabled",
  volumeRatio: "volumeEnabled",
  efficiencyLookback: "efficiencyEnabled",
  emaShort: "emaEnabled",
  emaMedium: "emaEnabled",
  emaLong: "emaEnabled",
  bottomLookback: "bottomEnabled",
  bottomDrawdownPct: "bottomEnabled",
  bottomConfirmDays: "bottomEnabled",
};

export function createParameterGrid(base: StrategyParams, sweep: SweepDefinition): StrategyParams[] {
  const rawEntries = Object.entries(sweep).filter(([, values]) => values && values.length) as Array<[
    keyof StrategyParams,
    Array<StrategyParams[keyof StrategyParams]>
  ]>;
  const entries = [
    ...rawEntries.filter(([key]) => !SWEEP_DEPENDENCIES[key]),
    ...rawEntries.filter(([key]) => SWEEP_DEPENDENCIES[key]),
  ];
  let combinations: StrategyParams[] = [normalizeStrategyParams(base)];
  for (const [key, values] of entries) {
    combinations = combinations.flatMap((combination) => {
      const dependency = SWEEP_DEPENDENCIES[key];
      if (dependency && combination[dependency] === false) return [combination];
      return values.map((value) => ({ ...combination, [key]: value } as StrategyParams));
    });
  }
  return combinations.filter((params) => validateParams(params).length === 0);
}

export function metricValue(result: BacktestResult, metric: OptimizationMetric): number {
  return result.metrics[metric];
}

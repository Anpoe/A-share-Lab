"use client";

import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BacktestResult,
  DEFAULT_PARAMS,
  EquityPoint,
  MarketRow,
  OptimizationMetric,
  StrategyParams,
  SweepDefinition,
  booleanList,
  createParameterGrid,
  generateDemoData,
  metricValue,
  normalizeStrategyParams,
  numberList,
  parseMarketCsv,
  runBacktest,
  validateParams,
} from "@/lib/backtest";

type Tab = "manual" | "auto" | "history";
type DataSource = "demo" | "csv" | "tdx";
type SweepKey = keyof SweepDefinition;
type SweepTextKey = keyof StrategyParams;
type SweepTextState = Record<SweepTextKey, string>;

type OptimizationContext = {
  parameterKeys?: SweepKey[];
  sweep?: SweepDefinition;
};

type LocalPreset = {
  id: number;
  name: string;
  params: StrategyParams;
  createdAt: string;
  updatedAt: string;
};

type HistoryItem = {
  id: number;
  mode: "manual" | "optimization";
  source: DataSource;
  startDate: string | null;
  endDate: string | null;
  params: StrategyParams;
  metrics: BacktestResult["metrics"];
  summary: {
    dataName?: string;
    metric?: OptimizationMetric;
    combinationCount?: number;
    completedCount?: number;
    context?: OptimizationContext;
  };
  createdAt: string;
};

type HistoryDetail = HistoryItem & {
  result: BacktestResult | {
    results: BacktestResult[];
    metric: OptimizationMetric;
    combinationCount: number;
    context?: OptimizationContext;
  };
};

type OptimizationJob = {
  id: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  metric: OptimizationMetric;
  totalCount: number;
  processedCount: number;
  successCount: number;
  failedCount: number;
  cancelRequested: boolean;
  progressPct: number;
  error: string;
  historyId: number | null;
  context?: OptimizationContext;
  results?: BacktestResult[];
  failures?: Array<{ comboIndex: number; error: string; attempts: number; elapsedSeconds: number }>;
};

type TdxStatus = {
  service: string;
  zipPath: string;
  zipExists: boolean;
  zipSizeMb: number;
  databaseExists: boolean;
  bottomFeaturesReady: boolean;
  rows?: number;
  symbols?: number;
  minDate?: string;
  maxDate?: string;
  importedAt?: string;
  warnings: string[];
  import: { running: boolean; progress: number; message: string; error: string };
};

const DATA_API = "/local-api";

const money = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const number2 = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const SWEEP_KEYS: SweepKey[] = [
  "priceMin", "priceMax", "gainMinPct", "gainMaxPct",
  "marketCapEnabled", "marketCapMinYi", "marketCapMaxYi", "excludeLimitUp", "excludeSt",
  "volumeEnabled", "volumeWindow", "volumeRatio", "efficiencyEnabled", "efficiencyLookback",
  "emaEnabled", "emaShort", "emaMedium", "emaLong",
  "bottomEnabled", "bottomLookback", "bottomDrawdownPct", "bottomConfirmDays",
  "maxDailyEntries", "maxPositions", "holdingDays", "initialCapital",
  "commissionRate", "minimumCommission", "stampDutyRate", "slippageBps",
];

const SWEEP_TEXT_KEYS: SweepTextKey[] = [...SWEEP_KEYS];

const PARAMETER_LABELS: Record<keyof StrategyParams, string> = {
  priceMin: "最低价格",
  priceMax: "最高价格",
  gainMinPct: "最低涨幅",
  gainMaxPct: "最高涨幅",
  marketCapEnabled: "历史市值筛选",
  marketCapMinYi: "最低市值",
  marketCapMaxYi: "最高市值",
  excludeLimitUp: "排除涨停",
  excludeSt: "排除ST",
  volumeEnabled: "缩量筛选",
  volumeWindow: "成交量均线",
  volumeRatio: "缩量系数",
  efficiencyEnabled: "效率局部最大",
  efficiencyLookback: "效率回看",
  emaEnabled: "EMA多头趋势",
  emaShort: "短期EMA",
  emaMedium: "中期EMA",
  emaLong: "长期EMA",
  bottomEnabled: "反转过滤",
  bottomLookback: "回撤观察",
  bottomDrawdownPct: "最小回撤",
  bottomConfirmDays: "确认突破",
  maxDailyEntries: "每日最多入选",
  maxPositions: "最大持仓",
  holdingDays: "持有交易日",
  initialCapital: "初始资金",
  commissionRate: "佣金率",
  minimumCommission: "最低佣金",
  stampDutyRate: "印花税率",
  slippageBps: "滑点",
};

function parameterValue(key: keyof StrategyParams, value: StrategyParams[keyof StrategyParams]): string {
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  const numeric = Number(value);
  if (["priceMin", "priceMax"].includes(key)) return `${numeric}元`;
  if (["gainMinPct", "gainMaxPct", "bottomDrawdownPct"].includes(key)) return `${numeric}%`;
  if (["marketCapMinYi", "marketCapMaxYi"].includes(key)) return `${numeric}亿元`;
  if (key === "volumeWindow") return `MA${numeric}`;
  if (["efficiencyLookback", "bottomLookback", "bottomConfirmDays", "holdingDays"].includes(key)) return `${numeric}日`;
  if (["maxDailyEntries", "maxPositions"].includes(key)) return `${numeric}只`;
  if (key === "initialCapital") return `¥${money.format(numeric)}`;
  if (["commissionRate", "stampDutyRate"].includes(key)) return `${number2.format(numeric * 100)}%`;
  if (key === "minimumCommission") return `¥${numeric}`;
  if (key === "slippageBps") return `${numeric}bp`;
  return String(value);
}

function activeStrategyKeys(params: StrategyParams): Array<keyof StrategyParams> {
  const keys: Array<keyof StrategyParams> = [
    "priceMin", "priceMax", "gainMinPct", "gainMaxPct", "excludeLimitUp", "excludeSt",
    "marketCapEnabled",
  ];
  if (params.marketCapEnabled) keys.push("marketCapMinYi", "marketCapMaxYi");
  keys.push("volumeEnabled");
  if (params.volumeEnabled) keys.push("volumeWindow", "volumeRatio");
  keys.push("efficiencyEnabled");
  if (params.efficiencyEnabled) keys.push("efficiencyLookback");
  keys.push("emaEnabled");
  if (params.emaEnabled) keys.push("emaShort", "emaMedium", "emaLong");
  keys.push("bottomEnabled");
  if (params.bottomEnabled) keys.push("bottomLookback", "bottomDrawdownPct", "bottomConfirmDays");
  keys.push(
    "maxDailyEntries", "maxPositions", "holdingDays", "initialCapital",
    "commissionRate", "minimumCommission", "stampDutyRate", "slippageBps",
  );
  return keys;
}

function sweepKeys(sweep?: SweepDefinition): SweepKey[] {
  if (!sweep) return [];
  return Object.entries(sweep)
    .filter(([, values]) => Array.isArray(values) && values.length > 0)
    .map(([key]) => key as SweepKey);
}

function sweepValuesText(values: Array<number | boolean>): string {
  return values.map((value) => typeof value === "boolean" ? (value ? "1" : "0") : String(value)).join(",");
}

function inferSweepFromResults(results: BacktestResult[]): SweepDefinition {
  const inferred: SweepDefinition = {};
  for (const key of SWEEP_KEYS) {
    const values = [...new Set(results.map((result) => result.params[key]))];
    if (values.length > 1) (inferred as Record<SweepKey, Array<number | boolean>>)[key] = values;
  }
  return inferred;
}

function optimizationContextFromHistory(detail: HistoryDetail): OptimizationContext {
  if (detail.mode !== "optimization") return {};
  const payload = detail.result as Exclude<HistoryDetail["result"], BacktestResult>;
  const stored = payload.context ?? detail.summary.context;
  if (stored?.sweep) {
    return {
      sweep: stored.sweep,
      parameterKeys: stored.parameterKeys?.length ? stored.parameterKeys : sweepKeys(stored.sweep),
    };
  }
  const inferredSweep = inferSweepFromResults(payload.results ?? []);
  return { sweep: inferredSweep, parameterKeys: sweepKeys(inferredSweep) };
}

function ParameterChips({ params, keys }: { params: StrategyParams; keys: Array<keyof StrategyParams> }) {
  return <div className="parameter-chips">{keys.map((key) => (
    <span className="parameter-chip" key={key}>
      <small>{PARAMETER_LABELS[key]}</small><strong>{parameterValue(key, params[key])}</strong>
    </span>
  ))}</div>;
}

function classFor(value: number, inverse = false): string {
  if (value === 0) return "metric-neutral";
  return inverse ? (value < 0 ? "metric-good" : "metric-bad") : (value > 0 ? "metric-good" : "metric-bad");
}

function EquityChart({ points }: { points: EquityPoint[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || points.length < 2) return;
    const draw = () => {
      const width = canvas.clientWidth;
      const height = 270;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.scale(ratio, ratio);
      context.clearRect(0, 0, width, height);

      const padding = { top: 18, right: 18, bottom: 26, left: 58 };
      const values = points.map((point) => point.equity);
      const min = Math.min(...values);
      const max = Math.max(...values);
      const range = Math.max(max - min, max * 0.01, 1);
      const plotWidth = width - padding.left - padding.right;
      const plotHeight = height - padding.top - padding.bottom;

      context.strokeStyle = "rgba(148, 163, 184, 0.14)";
      context.fillStyle = "#7f8ca3";
      context.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      context.lineWidth = 1;
      for (let line = 0; line <= 4; line += 1) {
        const y = padding.top + plotHeight * (line / 4);
        context.beginPath();
        context.moveTo(padding.left, y);
        context.lineTo(width - padding.right, y);
        context.stroke();
        const label = max - range * (line / 4);
        context.fillText(`${(label / 10_000).toFixed(1)}万`, 8, y + 4);
      }

      const xFor = (index: number) => padding.left + plotWidth * (index / (points.length - 1));
      const yFor = (value: number) => padding.top + plotHeight * (1 - (value - min) / range);
      const gradient = context.createLinearGradient(0, padding.top, 0, height - padding.bottom);
      gradient.addColorStop(0, "rgba(255, 83, 94, 0.28)");
      gradient.addColorStop(1, "rgba(255, 83, 94, 0.01)");
      context.beginPath();
      points.forEach((point, index) => {
        const x = xFor(index);
        const y = yFor(point.equity);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.lineTo(xFor(points.length - 1), height - padding.bottom);
      context.lineTo(xFor(0), height - padding.bottom);
      context.closePath();
      context.fillStyle = gradient;
      context.fill();

      context.beginPath();
      points.forEach((point, index) => {
        const x = xFor(index);
        const y = yFor(point.equity);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.strokeStyle = "#ff535e";
      context.lineWidth = 2;
      context.stroke();

      context.fillStyle = "#7f8ca3";
      context.fillText(points[0].date, padding.left, height - 7);
      const lastLabel = points.at(-1)?.date ?? "";
      const labelWidth = context.measureText(lastLabel).width;
      context.fillText(lastLabel, width - padding.right - labelWidth, height - 7);
    };
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [points]);

  return <canvas ref={canvasRef} className="equity-canvas" aria-label="账户权益曲线" />;
}

function MetricCards({ result }: { result: BacktestResult }) {
  const metrics = result.metrics;
  const cards = [
    ["总收益", `${number2.format(metrics.totalReturnPct)}%`, classFor(metrics.totalReturnPct)],
    ["年化收益", `${number2.format(metrics.annualizedReturnPct)}%`, classFor(metrics.annualizedReturnPct)],
    ["最大回撤", `${number2.format(metrics.maxDrawdownPct)}%`, classFor(metrics.maxDrawdownPct, true)],
    ["Calmar", number2.format(metrics.calmar), classFor(metrics.calmar)],
    ["Sharpe", number2.format(metrics.sharpe), classFor(metrics.sharpe)],
    ["胜率", `${number2.format(metrics.winRatePct)}%`, "metric-neutral"],
  ];
  return (
    <div className="metric-grid">
      {cards.map(([label, value, valueClass]) => (
        <article className="metric-card" key={label}>
          <span>{label}</span>
          <strong className={valueClass}>{value}</strong>
        </article>
      ))}
    </div>
  );
}

function ResultView({ result }: { result: BacktestResult }) {
  return (
    <div className="result-stack">
      <MetricCards result={result} />
      <section className="panel strategy-summary-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">STRATEGY PARAMETERS</span><h2>本次策略参数</h2></div>
          <span className="muted">仅隐藏未启用筛选的内部数值</span>
        </div>
        <ParameterChips params={result.params} keys={activeStrategyKeys(result.params)} />
      </section>
      <section className="panel chart-panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">EQUITY CURVE</span>
            <h2>账户权益曲线</h2>
          </div>
          <div className="chart-summary">
            <span>期末权益</span>
            <strong>¥{money.format(result.metrics.finalEquity)}</strong>
          </div>
        </div>
        <EquityChart points={result.equityCurve} />
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">TRADE LOG</span>
            <h2>交易明细</h2>
          </div>
          <div className="compact-stats">
            <span>信号 {result.metrics.signalCount}</span>
            <span>完成交易 {result.metrics.tradeCount}</span>
            <span>跳过 {result.metrics.skippedEntries}</span>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>股票</th><th>信号日</th><th>买入日</th><th>卖出日</th><th>买入价</th><th>卖出价</th><th>收益率</th><th>盈亏</th>
              </tr>
            </thead>
            <tbody>
              {result.trades.slice().reverse().slice(0, 100).map((trade, index) => (
                <tr key={`${trade.symbol}-${trade.entryDate}-${index}`}>
                  <td className="symbol-cell">{trade.symbol}</td>
                  <td>{trade.signalDate}</td>
                  <td>{trade.entryDate}</td>
                  <td>{trade.exitDate}</td>
                  <td>{trade.entryPrice.toFixed(3)}</td>
                  <td>{trade.exitPrice.toFixed(3)}</td>
                  <td className={classFor(trade.returnPct)}>{trade.returnPct.toFixed(2)}%</td>
                  <td className={classFor(trade.pnl)}>¥{money.format(trade.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!result.trades.length && <div className="empty-table">当前条件没有产生完整交易，请放宽筛选条件。</div>}
        </div>
      </section>
    </div>
  );
}

function NumberControl({
  label,
  value,
  onChange,
  step = 1,
  min,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  suffix?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <div className="input-shell">
        <input type="number" value={value} min={min} step={step} onChange={(event) => onChange(Number(event.target.value))} />
        {suffix && <em>{suffix}</em>}
      </div>
    </label>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

function SweepField({ label, value, onChange, hint }: { label: string; value: string; onChange: (value: string) => void; hint: string }) {
  return (
    <label className="sweep-field">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} />
      <small>{hint}</small>
    </label>
  );
}

export default function BacktestWorkbench() {
  const [rows, setRows] = useState<MarketRow[]>(() => generateDemoData());
  const [dataName, setDataName] = useState("内置演示数据（非真实行情）");
  const [dataSource, setDataSource] = useState<DataSource>("demo");
  const [tdxStatus, setTdxStatus] = useState<TdxStatus | null>(null);
  const [tdxImporting, setTdxImporting] = useState(false);
  const [realStartDate, setRealStartDate] = useState("2018-01-01");
  const [realEndDate, setRealEndDate] = useState("2026-07-16");
  const [params, setParams] = useState<StrategyParams>(DEFAULT_PARAMS);
  const [tab, setTab] = useState<Tab>("manual");
  const [manualResult, setManualResult] = useState<BacktestResult | null>(null);
  const [autoResults, setAutoResults] = useState<BacktestResult[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const cancelRef = useRef(false);
  const monitoringJobRef = useRef<string | null>(null);
  const [optimizationJob, setOptimizationJob] = useState<OptimizationJob | null>(null);
  const [resultContext, setResultContext] = useState<OptimizationContext>({});
  const [metric, setMetric] = useState<OptimizationMetric>("calmar");
  const [presetName, setPresetName] = useState("");
  const [presets, setPresets] = useState<LocalPreset[]>([]);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [storageBusy, setStorageBusy] = useState(false);
  const [sweepText, setSweepText] = useState<SweepTextState>({
    priceMin: "3,5",
    priceMax: "100",
    gainMinPct: "2,3,4",
    gainMaxPct: "10,15",
    marketCapEnabled: "0",
    marketCapMinYi: "20",
    marketCapMaxYi: "5000",
    excludeLimitUp: "1",
    excludeSt: "1",
    volumeEnabled: "1",
    volumeWindow: "5,10",
    volumeRatio: "0.55,0.67,0.8",
    efficiencyEnabled: "0",
    efficiencyLookback: "5,10,15,20",
    emaEnabled: "0",
    emaShort: "20",
    emaMedium: "50",
    emaLong: "100",
    bottomEnabled: "0",
    bottomLookback: "60",
    bottomDrawdownPct: "20",
    bottomConfirmDays: "3",
    holdingDays: "1,2,3",
    maxDailyEntries: "3,5",
    maxPositions: "8,10",
    initialCapital: "1000000",
    commissionRate: "0.00025",
    minimumCommission: "5",
    stampDutyRate: "0.0005",
    slippageBps: "10",
  });

  const dataSummary = useMemo(() => {
    const dates = [...new Set(rows.map((row) => row.date))].sort();
    return {
      stocks: new Set(rows.map((row) => row.symbol)).size,
      rows: rows.length,
      first: dates[0] ?? "—",
      last: dates.at(-1) ?? "—",
    };
  }, [rows]);

  const sweep = useMemo<SweepDefinition>(() => ({
    priceMin: numberList(sweepText.priceMin),
    priceMax: numberList(sweepText.priceMax),
    gainMinPct: numberList(sweepText.gainMinPct),
    gainMaxPct: numberList(sweepText.gainMaxPct),
    marketCapEnabled: booleanList(sweepText.marketCapEnabled),
    marketCapMinYi: numberList(sweepText.marketCapMinYi),
    marketCapMaxYi: numberList(sweepText.marketCapMaxYi),
    excludeLimitUp: booleanList(sweepText.excludeLimitUp),
    excludeSt: booleanList(sweepText.excludeSt),
    volumeEnabled: booleanList(sweepText.volumeEnabled),
    volumeWindow: numberList(sweepText.volumeWindow, true),
    volumeRatio: numberList(sweepText.volumeRatio),
    efficiencyEnabled: booleanList(sweepText.efficiencyEnabled),
    efficiencyLookback: numberList(sweepText.efficiencyLookback, true),
    emaEnabled: booleanList(sweepText.emaEnabled),
    emaShort: numberList(sweepText.emaShort, true),
    emaMedium: numberList(sweepText.emaMedium, true),
    emaLong: numberList(sweepText.emaLong, true),
    bottomEnabled: booleanList(sweepText.bottomEnabled),
    bottomLookback: numberList(sweepText.bottomLookback, true),
    bottomDrawdownPct: numberList(sweepText.bottomDrawdownPct),
    bottomConfirmDays: numberList(sweepText.bottomConfirmDays, true),
    holdingDays: numberList(sweepText.holdingDays, true),
    maxDailyEntries: numberList(sweepText.maxDailyEntries, true),
    maxPositions: numberList(sweepText.maxPositions, true),
    initialCapital: numberList(sweepText.initialCapital),
    commissionRate: numberList(sweepText.commissionRate),
    minimumCommission: numberList(sweepText.minimumCommission),
    stampDutyRate: numberList(sweepText.stampDutyRate),
    slippageBps: numberList(sweepText.slippageBps),
  }), [sweepText]);

  const combinationCount = useMemo(() => createParameterGrid(params, sweep).length, [params, sweep]);
  const resultParameterKeys = useMemo<SweepKey[]>(() => {
    const stored = (resultContext.parameterKeys ?? []).filter((key) => key in PARAMETER_LABELS);
    if (stored.length) return stored;
    const fromSweep = sweepKeys(resultContext.sweep);
    if (fromSweep.length) return fromSweep;
    return sweepKeys(inferSweepFromResults(autoResults));
  }, [autoResults, resultContext]);

  const update = <K extends keyof StrategyParams>(key: K, value: StrategyParams[K]) => {
    setParams((current) => ({ ...current, [key]: value }));
  };
  const updateSweepText = (key: SweepTextKey, value: string) => {
    setSweepText((current) => ({ ...current, [key]: value }));
  };

  const restoreSweepDefinition = useCallback((restored?: SweepDefinition, baseParams?: StrategyParams) => {
    if (!restored) return;
    setSweepText((current) => {
      const next = { ...current };
      for (const key of SWEEP_TEXT_KEYS) {
        const values = restored[key];
        if (values?.length) next[key] = sweepValuesText(values as Array<number | boolean>);
        else if (baseParams) {
          const value = baseParams[key];
          next[key] = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
        }
      }
      return next;
    });
  }, []);

  const readApi = useCallback(async <T,>(path: string, options?: RequestInit): Promise<T> => {
    const response = await fetch(`${DATA_API}${path}`, options);
    const responseText = await response.text();
    let payload: { detail?: string } & Record<string, unknown> = {};
    try {
      payload = responseText ? JSON.parse(responseText) as typeof payload : {};
    } catch {
      throw new Error(`本地服务返回异常（HTTP ${response.status}）：${responseText || "空响应"}`);
    }
    if (!response.ok) throw new Error(payload.detail ?? `本地服务请求失败（HTTP ${response.status}）`);
    return payload as T;
  }, []);

  const refreshPresets = useCallback(async () => {
    const payload = await readApi<{ items: LocalPreset[] }>("/presets", { cache: "no-store" });
    setPresets(payload.items);
  }, [readApi]);

  const refreshHistory = useCallback(async () => {
    const payload = await readApi<{ items: HistoryItem[] }>("/history?limit=200", { cache: "no-store" });
    setHistoryItems(payload.items);
  }, [readApi]);

  const monitorOptimizationJob = useCallback(async (jobId: string) => {
    if (monitoringJobRef.current === jobId) return;
    monitoringJobRef.current = jobId;
    setRunning(true);
    setTab("auto");
    let reconnectCount = 0;
    while (monitoringJobRef.current === jobId) {
      try {
        const job = await readApi<OptimizationJob>(`/tdx/optimization-jobs/${jobId}`, { cache: "no-store" });
        reconnectCount = 0;
        setOptimizationJob(job);
        if (job.context) setResultContext(job.context);
        setMetric(job.metric);
        setProgress(job.progressPct);
        if (["completed", "cancelled", "failed"].includes(job.status)) {
          let detail = await readApi<OptimizationJob>(`/tdx/optimization-jobs/${jobId}?includeResults=true`, { cache: "no-store" });
          // 任务状态与历史记录分别落盘，极短时间内可能先看到终态；等待历史编号可避免刷新后历史缺席。
          for (let attempt = 0; attempt < 3 && detail.successCount > 0 && !detail.historyId; attempt += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            detail = await readApi<OptimizationJob>(`/tdx/optimization-jobs/${jobId}?includeResults=true`, { cache: "no-store" });
          }
          setOptimizationJob(detail);
          if (detail.context) setResultContext(detail.context);
          setAutoResults(detail.results ?? []);
          await refreshHistory();
          if (detail.status === "completed") {
            setNotice(`后台遍历完成：成功 ${detail.successCount} 组，失败 ${detail.failedCount} 组`);
            if (detail.failedCount) setError(`有 ${detail.failedCount} 组参数失败，可在后台日志中查看详情`);
          } else if (detail.status === "cancelled") {
            setNotice(`遍历已取消，已保留 ${detail.successCount} 组成功结果`);
          } else {
            setError(detail.error || "后台遍历任务失败");
          }
          monitoringJobRef.current = null;
          setRunning(false);
          return;
        }
      } catch (reason) {
        reconnectCount += 1;
        const message = reason instanceof Error ? reason.message : "本地服务暂时无法连接";
        setNotice(`进度连接暂时中断，后台任务仍会继续；正在第 ${reconnectCount} 次重连…`);
        if (reconnectCount >= 3) setError(message);
      }
      await new Promise((resolve) => window.setTimeout(resolve, reconnectCount ? 2000 : 1000));
    }
  }, [readApi, refreshHistory]);

  const resumeActiveOptimization = useCallback(async () => {
    const payload = await readApi<{ job: OptimizationJob | null }>("/tdx/optimization-jobs/active", { cache: "no-store" });
    if (!payload.job) return;
    setOptimizationJob(payload.job);
    if (payload.job.context) {
      setResultContext(payload.job.context);
      restoreSweepDefinition(payload.job.context.sweep);
    }
    setProgress(payload.job.progressPct);
    setNotice(`已恢复后台遍历任务：${payload.job.processedCount}/${payload.job.totalCount} 组`);
    void monitorOptimizationJob(payload.job.id);
  }, [monitorOptimizationJob, readApi, restoreSweepDefinition]);

  const saveCurrentPreset = async () => {
    try {
      setStorageBusy(true);
      setError("");
      setNotice("");
      const name = presetName.trim();
      if (!name) throw new Error("请先填写预设名称");
      await readApi<LocalPreset>("/presets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, params }),
      });
      await refreshPresets();
      setPresetName("");
      setNotice(`参数预设“${name}”已保存到本地文件`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存参数预设失败");
    } finally {
      setStorageBusy(false);
    }
  };

  const removePreset = async (preset: LocalPreset) => {
    try {
      setStorageBusy(true);
      setError("");
      await readApi<{ deleted: boolean }>(`/presets/${preset.id}`, { method: "DELETE" });
      await refreshPresets();
      setNotice(`已删除参数预设“${preset.name}”`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "删除参数预设失败");
    } finally {
      setStorageBusy(false);
    }
  };

  const applyPreset = (preset: LocalPreset) => {
    setParams(normalizeStrategyParams(preset.params));
    setManualResult(null);
    setAutoResults([]);
    setNotice(`已载入参数预设“${preset.name}”`);
  };

  const persistHistory = async ({
    mode,
    result,
    resultPayload,
    summary,
  }: {
    mode: "manual" | "optimization";
    result: BacktestResult;
    resultPayload: HistoryDetail["result"];
    summary?: HistoryItem["summary"];
  }) => {
    const startDate = dataSource === "tdx" ? realStartDate : dataSummary.first;
    const endDate = dataSource === "tdx" ? realEndDate : dataSummary.last;
    await readApi<HistoryDetail>("/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode,
        source: dataSource,
        startDate,
        endDate,
        params: result.params,
        metrics: result.metrics,
        result: resultPayload,
        summary: { dataName, ...summary },
      }),
    });
    await refreshHistory();
  };

  const fetchTdxStatus = useCallback(async () => {
    const response = await fetch(`${DATA_API}/tdx/status`, { cache: "no-store" });
    if (!response.ok) throw new Error("本地TDX数据服务没有响应");
    const status = await response.json() as TdxStatus;
    setTdxStatus(status);
    if (status.maxDate) setRealEndDate((current) => current === "2026-07-16" ? status.maxDate! : current);
    return status;
  }, []);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void fetchTdxStatus().catch(() => setTdxStatus(null));
      void Promise.all([refreshPresets(), refreshHistory()]).catch(() => {
        setError("本地保存服务暂不可用，请确认后端已启动");
      });
      void resumeActiveOptimization().catch(() => {
        // 没有活动任务或后端尚未就绪时，不影响手动回测页面。
      });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [fetchTdxStatus, refreshHistory, refreshPresets, resumeActiveOptimization]);

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setError("");
      const parsed = parseMarketCsv(await file.text());
      setRows(parsed);
      setDataName(file.name);
      setDataSource("csv");
      setManualResult(null);
      setAutoResults([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "CSV 读取失败");
    } finally {
      event.target.value = "";
    }
  };

  const requestRealBacktest = async (selectedParams: StrategyParams, detailed = true) => {
    const response = await fetch(`${DATA_API}/tdx/backtest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ params: selectedParams, startDate: realStartDate, endDate: realEndDate, detailed }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail ?? "TDX回测失败");
    return payload as BacktestResult;
  };

  const runManual = async () => {
    try {
      setError("");
      setNotice("");
      const validation = validateParams(params);
      if (validation.length) throw new Error(validation.join("；"));
      setRunning(true);
      const result = dataSource === "tdx" ? await requestRealBacktest(params) : runBacktest(rows, params);
      setManualResult(result);
      try {
        await persistHistory({ mode: "manual", result, resultPayload: result });
        setNotice("本次回测已自动保存到本地历史记录");
      } catch (saveReason) {
        setError(`回测已完成，但历史保存失败：${saveReason instanceof Error ? saveReason.message : "未知错误"}`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "回测运行失败");
    } finally {
      setRunning(false);
    }
  };

  const importTdxData = async () => {
    try {
      setError("");
      setTdxImporting(true);
      const response = await fetch(`${DATA_API}/tdx/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ zipPath: tdxStatus?.zipPath }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "无法启动TDX导入");
      for (let attempt = 0; attempt < 1800; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const status = await fetchTdxStatus();
        if (!status.import.running) {
          if (status.import.error) throw new Error(status.import.error);
          if (status.databaseExists) {
            setDataSource("tdx");
            setDataName("TDX沪深京真实日线");
          }
          break;
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "TDX导入失败");
    } finally {
      setTdxImporting(false);
    }
  };

  const runOptimization = async () => {
    const grid = createParameterGrid(params, sweep);
    const context: OptimizationContext = { parameterKeys: sweepKeys(sweep), sweep };
    if (!grid.length) {
      setError("没有有效参数组合，请检查候选值。 ");
      return;
    }
    if (dataSource !== "tdx" && grid.length > 5000) {
      setError(`当前有 ${grid.length} 组组合，浏览器演示/CSV模式暂时限制在5000组以内；真实TDX模式已经取消组合数量限制。`);
      return;
    }
    setError("");
    setNotice("");
    setRunning(true);
    setProgress(0);
    setAutoResults([]);
    setResultContext(context);
    cancelRef.current = false;

    if (dataSource === "tdx") {
      try {
        const job = await readApi<OptimizationJob>("/tdx/optimization-jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            metric,
            context,
            jobs: grid.map((jobParams) => ({
              params: jobParams,
              startDate: realStartDate,
              endDate: realEndDate,
              detailed: false,
            })),
          }),
        });
        setOptimizationJob(job);
        setNotice(`后台遍历任务已创建：共 ${job.totalCount} 组。关闭或刷新页面不会中断。`);
        void monitorOptimizationJob(job.id);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "无法创建后台遍历任务");
        setRunning(false);
      }
      return;
    }

    setOptimizationJob(null);
    const results: BacktestResult[] = [];
    try {
      for (let index = 0; index < grid.length; index += 1) {
        if (cancelRef.current) break;
        results.push(runBacktest(rows, grid[index]));
        if (index % 5 === 0 || index === grid.length - 1) {
          setProgress(((index + 1) / grid.length) * 100);
          await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
      }
      results.sort((a, b) => metricValue(b, metric) - metricValue(a, metric));
      const topResults = results.slice(0, 50);
      setAutoResults(topResults);
      if (topResults.length) {
        try {
          await persistHistory({
            mode: "optimization",
            result: topResults[0],
            resultPayload: { results: topResults, metric, combinationCount: grid.length, context },
            summary: { metric, combinationCount: grid.length, completedCount: results.length, context },
          });
          setNotice(`本次遍历已保存：完成 ${results.length} 组，保留前 ${topResults.length} 名`);
        } catch (saveReason) {
          setError(`遍历已完成，但历史保存失败：${saveReason instanceof Error ? saveReason.message : "未知错误"}`);
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "参数遍历失败");
    } finally {
      setRunning(false);
    }
  };

  const stopOptimization = async () => {
    if (optimizationJob && ["queued", "running"].includes(optimizationJob.status)) {
      try {
        const job = await readApi<OptimizationJob>(`/tdx/optimization-jobs/${optimizationJob.id}/cancel`, { method: "POST" });
        setOptimizationJob(job);
        setNotice("已发送取消请求；当前组合完成后停止，并保留已有结果。 ");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "取消后台任务失败");
      }
      return;
    }
    cancelRef.current = true;
  };

  const applyResult = async (result: BacktestResult) => {
    const normalizedParams = normalizeStrategyParams(result.params);
    setParams(normalizedParams);
    setTab("manual");
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (dataSource === "tdx") {
      try {
        setRunning(true);
        setManualResult(await requestRealBacktest(normalizedParams));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "读取组合明细失败");
      } finally {
        setRunning(false);
      }
    } else {
      setManualResult(result);
    }
  };

  const viewHistory = async (item: HistoryItem) => {
    try {
      setStorageBusy(true);
      setError("");
      const detail = await readApi<HistoryDetail>(`/history/${item.id}`, { cache: "no-store" });
      const restoredParams = normalizeStrategyParams(detail.params);
      setParams(restoredParams);
      if (detail.source === "tdx") {
        setDataSource("tdx");
        setDataName("TDX沪深京真实日线");
        if (detail.startDate) setRealStartDate(detail.startDate);
        if (detail.endDate) setRealEndDate(detail.endDate);
      }
      if (detail.mode === "manual") {
        setManualResult(detail.result as BacktestResult);
        setTab("manual");
      } else {
        const optimization = detail.result as Exclude<HistoryDetail["result"], BacktestResult>;
        const restoredContext = optimizationContextFromHistory(detail);
        setResultContext(restoredContext);
        restoreSweepDefinition(restoredContext.sweep, restoredParams);
        setAutoResults(optimization.results ?? []);
        setMetric(optimization.metric ?? "calmar");
        setTab("auto");
      }
      setNotice(`已打开 ${new Date(detail.createdAt).toLocaleString("zh-CN")} 的历史记录`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取历史记录失败");
    } finally {
      setStorageBusy(false);
    }
  };

  const restoreHistory = async (item: HistoryItem) => {
    try {
      setStorageBusy(true);
      setError("");
      const detail = await readApi<HistoryDetail>(`/history/${item.id}`, { cache: "no-store" });
      const restoredParams = normalizeStrategyParams(detail.params);
      setParams(restoredParams);
      if (detail.source === "tdx") {
        setDataSource("tdx");
        setDataName("TDX沪深京真实日线");
        if (detail.startDate) setRealStartDate(detail.startDate);
        if (detail.endDate) setRealEndDate(detail.endDate);
      }
      if (detail.mode === "optimization") {
        const restoredContext = optimizationContextFromHistory(detail);
        setResultContext(restoredContext);
        restoreSweepDefinition(restoredContext.sweep, restoredParams);
        const optimization = detail.result as Exclude<HistoryDetail["result"], BacktestResult>;
        setMetric(optimization.metric ?? detail.summary.metric ?? "calmar");
        setAutoResults([]);
        setTab("auto");
        setNotice("已恢复最佳组合、遍历候选值、排序目标和回测区间，可重新遍历");
      } else {
        setManualResult(null);
        setTab("manual");
        setNotice("已恢复手动回测参数和回测区间，可重新运行");
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复历史参数失败");
    } finally {
      setStorageBusy(false);
    }
  };

  const removeHistory = async (item: HistoryItem) => {
    if (!window.confirm("确定删除这条本地回测记录吗？")) return;
    try {
      setStorageBusy(true);
      setError("");
      await readApi<{ deleted: boolean }>(`/history/${item.id}`, { method: "DELETE" });
      await refreshHistory();
      setNotice("本地回测记录已删除");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "删除历史记录失败");
    } finally {
      setStorageBusy(false);
    }
  };

  const best = autoResults[0];
  const displayedResultParameterKeys: Array<keyof StrategyParams> = resultParameterKeys.length
    ? resultParameterKeys
    : best ? activeStrategyKeys(best.params) : [];
  const needsBottomFeatureImport = Boolean(
    params.bottomEnabled && tdxStatus?.databaseExists && !tdxStatus.bottomFeaturesReady,
  );

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">A</div>
        <div className="brand-copy">
          <strong>A股策略实验室</strong>
          <span>ENTRY LAB · 日线回测第一阶段</span>
        </div>
        <div className="data-pill">
          <i />
          <span>{dataName}</span>
          <strong>{dataSource === "tdx" ? `${money.format(tdxStatus?.symbols ?? 0)}只 · ${money.format(tdxStatus?.rows ?? 0)}行` : `${dataSummary.stocks}只 · ${money.format(dataSummary.rows)}行`}</strong>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <section className="side-section data-section">
            <div className="side-title"><span>01</span><h2>行情数据</h2></div>
            <label className="upload-button">
              导入 CSV 行情
              <input type="file" accept=".csv,text/csv" onChange={handleFile} />
            </label>
            <button className="ghost-button" type="button" onClick={() => {
              setRows(generateDemoData());
              setDataName("内置演示数据（非真实行情）");
              setDataSource("demo");
              setManualResult(null);
              setAutoResults([]);
            }}>恢复演示数据</button>
            <button className={`tdx-button ${dataSource === "tdx" ? "selected" : ""}`} type="button" disabled={!tdxStatus || tdxImporting} onClick={() => {
              if (needsBottomFeatureImport || !tdxStatus?.databaseExists) {
                void importTdxData();
              } else {
                setDataSource("tdx");
                setDataName("TDX沪深京真实日线");
                setManualResult(null);
                setAutoResults([]);
              }
            }}>
              {!tdxStatus ? "TDX数据服务未启动" : tdxImporting || tdxStatus.import.running ? `正在导入 ${tdxStatus.import.progress.toFixed(0)}%` : needsBottomFeatureImport ? "升级TDX反转特征" : tdxStatus.databaseExists ? "使用TDX真实日线" : "导入 hsjday.zip"}
            </button>
            <div className="data-range"><span>{dataSource === "tdx" ? tdxStatus?.minDate : dataSummary.first}</span><b>→</b><span>{dataSource === "tdx" ? tdxStatus?.maxDate : dataSummary.last}</span></div>
            {dataSource === "tdx" && <div className="real-date-range">
              <label><span>回测开始</span><input type="date" value={realStartDate} min={tdxStatus?.minDate} max={realEndDate} onChange={(event) => setRealStartDate(event.target.value)} /></label>
              <label><span>回测结束</span><input type="date" value={realEndDate} min={realStartDate} max={tdxStatus?.maxDate} onChange={(event) => setRealEndDate(event.target.value)} /></label>
            </div>}
            <p>必需列：date、symbol、open、high、low、close、volume；amount、市值和交易状态为可选列。</p>
            {dataSource === "tdx" && <p className="tdx-warning">真实TDX包不含历史ST名称和市值；当前忽略ST开关，市值筛选需保持关闭。</p>}
          </section>

          <section className="side-section">
            <div className="side-title"><span>02</span><h2>入场筛选</h2></div>
            <div className="two-columns">
              <NumberControl label="最低价格" value={params.priceMin} onChange={(value) => update("priceMin", value)} step={0.5} suffix="元" />
              <NumberControl label="最高价格" value={params.priceMax} onChange={(value) => update("priceMax", value)} step={1} suffix="元" />
              <NumberControl label="最低涨幅" value={params.gainMinPct} onChange={(value) => update("gainMinPct", value)} step={0.5} suffix="%" />
              <NumberControl label="最高涨幅" value={params.gainMaxPct} onChange={(value) => update("gainMaxPct", value)} step={0.5} suffix="%" />
            </div>
            <Toggle label="排除涨停" checked={params.excludeLimitUp} onChange={(value) => update("excludeLimitUp", value)} />
            <Toggle label="排除 ST / *ST" checked={params.excludeSt} onChange={(value) => update("excludeSt", value)} />
            <Toggle label="启用历史市值" checked={params.marketCapEnabled} onChange={(value) => update("marketCapEnabled", value)} />
            {params.marketCapEnabled && <div className="two-columns nested-controls">
              <NumberControl label="最低市值" value={params.marketCapMinYi} onChange={(value) => update("marketCapMinYi", value)} suffix="亿" />
              <NumberControl label="最高市值" value={params.marketCapMaxYi} onChange={(value) => update("marketCapMaxYi", value)} suffix="亿" />
            </div>}
          </section>

          <section className="side-section">
            <div className="side-title"><span>03</span><h2>量价、反转与趋势</h2></div>
            <Toggle label="缩量筛选" checked={params.volumeEnabled} onChange={(value) => update("volumeEnabled", value)} />
            {params.volumeEnabled && <div className="two-columns nested-controls">
              <NumberControl label="成交量均线" value={params.volumeWindow} onChange={(value) => update("volumeWindow", Math.round(value))} min={2} suffix="日" />
              <NumberControl label="缩量系数" value={params.volumeRatio} onChange={(value) => update("volumeRatio", value)} step={0.01} />
            </div>}
            <Toggle label="(C-O)/Volume 局部最大" checked={params.efficiencyEnabled} onChange={(value) => update("efficiencyEnabled", value)} />
            {params.efficiencyEnabled && <div className="nested-controls">
              <NumberControl label="局部最大值回看" value={params.efficiencyLookback} onChange={(value) => update("efficiencyLookback", Math.round(value))} min={2} suffix="日" />
            </div>}
            <Toggle label="EMA 多头趋势" checked={params.emaEnabled} onChange={(value) => update("emaEnabled", value)} />
            {params.emaEnabled && <div className="three-columns nested-controls">
              <NumberControl label="短" value={params.emaShort} onChange={(value) => update("emaShort", Math.round(value))} />
              <NumberControl label="中" value={params.emaMedium} onChange={(value) => update("emaMedium", Math.round(value))} />
              <NumberControl label="长" value={params.emaLong} onChange={(value) => update("emaLong", Math.round(value))} />
            </div>}
            <Toggle label="反转过滤（低位 + 突破确认）" checked={params.bottomEnabled} onChange={(value) => update("bottomEnabled", value)} />
            {params.bottomEnabled && <>
              <div className="three-columns nested-controls">
                <NumberControl label="回撤观察" value={params.bottomLookback} onChange={(value) => update("bottomLookback", Math.round(value))} min={20} suffix="日" />
                <NumberControl label="最小回撤" value={params.bottomDrawdownPct} onChange={(value) => update("bottomDrawdownPct", value)} step={1} min={1} suffix="%" />
                <NumberControl label="确认突破" value={params.bottomConfirmDays} onChange={(value) => update("bottomConfirmDays", Math.round(value))} min={2} suffix="日" />
              </div>
              <p className="rule-note">T日收盘需低于T-1之前阶段高点至少设定回撤，并突破此前N日最高收盘价。回撤观察支持20/60/120日，确认支持2/3/5日。</p>
            </>}
          </section>

          <section className="side-section">
            <div className="side-title"><span>04</span><h2>持仓与成交</h2></div>
            <div className="two-columns">
              <NumberControl label="每日最多入选" value={params.maxDailyEntries} onChange={(value) => update("maxDailyEntries", Math.round(value))} min={0} suffix="只" />
              <NumberControl label="最大持仓" value={params.maxPositions} onChange={(value) => update("maxPositions", Math.round(value))} min={1} suffix="只" />
              <NumberControl label="买入后持有" value={params.holdingDays} onChange={(value) => update("holdingDays", Math.round(value))} min={1} suffix="日" />
              <NumberControl label="滑点" value={params.slippageBps} onChange={(value) => update("slippageBps", value)} step={1} suffix="bp" />
            </div>
            <NumberControl label="初始资金" value={params.initialCapital} onChange={(value) => update("initialCapital", value)} step={100000} suffix="元" />
            <p className="rule-note">T日收盘产生信号，T+1日开盘买入；持有1日表示再下一个交易日开盘卖出。</p>
          </section>

          <section className="side-section persistence-section">
            <div className="side-title"><span>05</span><h2>本地参数预设</h2></div>
            <div className="preset-save-row">
              <input
                value={presetName}
                maxLength={80}
                placeholder="输入预设名称"
                onChange={(event) => setPresetName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveCurrentPreset();
                }}
              />
              <button type="button" disabled={storageBusy} onClick={saveCurrentPreset}>保存</button>
            </div>
            <p className="storage-note">保存左侧全部指标和成交参数；同名预设会更新。数据写入本机 data/app_state.sqlite3。</p>
            <div className="preset-list">
              {presets.map((preset) => (
                <div className="preset-item" key={preset.id}>
                  <button className="preset-load" type="button" onClick={() => applyPreset(preset)}>
                    <strong>{preset.name}</strong>
                    <span>{new Date(preset.updatedAt).toLocaleString("zh-CN")}</span>
                  </button>
                  <button className="preset-delete" type="button" disabled={storageBusy} onClick={() => removePreset(preset)} aria-label={`删除${preset.name}`}>×</button>
                </div>
              ))}
              {!presets.length && <div className="preset-empty">还没有保存参数预设</div>}
            </div>
          </section>
        </aside>

        <section className="content">
          <div className="hero-row">
            <div>
              <span className="eyebrow">BACKTEST CONTROL</span>
              <h1>先验证入场，再寻找稳定参数</h1>
              <p>手动模式用于理解单组参数，自动模式对候选值做笛卡尔积遍历。两者使用同一个成交引擎。</p>
            </div>
            <div className="timing-card"><span>当前出场</span><strong>持有 {params.holdingDays} 个交易日</strong><small>下一可交易日开盘成交</small></div>
          </div>

          <nav className="tabs" aria-label="回测模式">
            <button className={tab === "manual" ? "active" : ""} type="button" onClick={() => setTab("manual")}>手动回测</button>
            <button className={tab === "auto" ? "active" : ""} type="button" onClick={() => setTab("auto")}>自动遍历 <span>{combinationCount}</span></button>
            <button className={tab === "history" ? "active" : ""} type="button" onClick={() => setTab("history")}>历史记录 <span>{historyItems.length}</span></button>
          </nav>

          {error && <div className="error-banner">{error}</div>}
          {notice && <div className="success-banner">{notice}</div>}

          {tab === "manual" && (
            <>
              <section className="run-strip">
                <div><strong>当前参数检查</strong><span>{validateParams(params).length ? validateParams(params).join("；") : "参数有效，可以运行"}</span></div>
                <button className="primary-button" type="button" disabled={running} onClick={runManual}>{running ? "正在计算…" : "运行本组参数"}</button>
              </section>
              {manualResult ? <ResultView result={manualResult} /> : (
                <section className="empty-state panel">
                  <span>MANUAL TEST</span>
                  <h2>调整左侧参数，然后运行第一组回测</h2>
                  <p>演示数据只用于确认功能和流程，正式比较参数前请导入真实的历史行情。</p>
                </section>
              )}
            </>
          )}

          {tab === "auto" && (
            <div className="auto-layout">
              <section className="panel sweep-panel">
                <div className="panel-heading">
                  <div><span className="eyebrow">PARAMETER GRID</span><h2>候选参数空间</h2></div>
                  <div className="combo-badge"><strong>{combinationCount}</strong><span>有效组合</span></div>
                </div>
                <p className="panel-description">全部策略参数始终显示，并与左侧开关独立。用逗号分隔候选值；开关使用 1（开启）和 0（关闭）。关闭某筛选的组合不会重复展开其内部周期和阈值。</p>
                <div className="sweep-grid">
                  <h3 className="sweep-group-title">价格、涨幅与基础排除</h3>
                  <SweepField label="最低价格" value={sweepText.priceMin} onChange={(value) => updateSweepText("priceMin", value)} hint="例：3, 5, 8" />
                  <SweepField label="最高价格" value={sweepText.priceMax} onChange={(value) => updateSweepText("priceMax", value)} hint="例：50, 100" />
                  <SweepField label="最低涨幅 %" value={sweepText.gainMinPct} onChange={(value) => updateSweepText("gainMinPct", value)} hint="例：2, 3, 4" />
                  <SweepField label="最高涨幅 %" value={sweepText.gainMaxPct} onChange={(value) => updateSweepText("gainMaxPct", value)} hint="例：10, 15" />
                  <SweepField label="排除涨停" value={sweepText.excludeLimitUp} onChange={(value) => updateSweepText("excludeLimitUp", value)} hint="开关：1=开启，0=关闭" />
                  <SweepField label="排除 ST / *ST" value={sweepText.excludeSt} onChange={(value) => updateSweepText("excludeSt", value)} hint="开关：1=开启，0=关闭；TDX无历史ST" />

                  <h3 className="sweep-group-title">市值、成交量与效率</h3>
                  <SweepField label="历史市值筛选" value={sweepText.marketCapEnabled} onChange={(value) => updateSweepText("marketCapEnabled", value)} hint="开关：1=开启，0=关闭；TDX暂不支持开启" />
                  <SweepField label="最低市值（亿元）" value={sweepText.marketCapMinYi} onChange={(value) => updateSweepText("marketCapMinYi", value)} hint="例：20, 50" />
                  <SweepField label="最高市值（亿元）" value={sweepText.marketCapMaxYi} onChange={(value) => updateSweepText("marketCapMaxYi", value)} hint="例：1000, 5000" />
                  <SweepField label="缩量筛选" value={sweepText.volumeEnabled} onChange={(value) => updateSweepText("volumeEnabled", value)} hint="开关：1=开启，0=关闭" />
                  <SweepField label="成交量均线" value={sweepText.volumeWindow} onChange={(value) => updateSweepText("volumeWindow", value)} hint="整数：5, 10, 20" />
                  <SweepField label="缩量系数" value={sweepText.volumeRatio} onChange={(value) => updateSweepText("volumeRatio", value)} hint="例：0.55, 0.67, 0.8" />
                  <SweepField label="效率局部最大" value={sweepText.efficiencyEnabled} onChange={(value) => updateSweepText("efficiencyEnabled", value)} hint="开关：1=开启，0=关闭" />
                  <SweepField label="效率回看日数" value={sweepText.efficiencyLookback} onChange={(value) => updateSweepText("efficiencyLookback", value)} hint="整数：5, 10, 15, 20, 30" />

                  <h3 className="sweep-group-title">EMA 趋势与底部反转</h3>
                  <SweepField label="EMA 多头趋势" value={sweepText.emaEnabled} onChange={(value) => updateSweepText("emaEnabled", value)} hint="开关：1=开启，0=关闭" />
                  <SweepField label="短期 EMA" value={sweepText.emaShort} onChange={(value) => updateSweepText("emaShort", value)} hint="例：10, 20" />
                  <SweepField label="中期 EMA" value={sweepText.emaMedium} onChange={(value) => updateSweepText("emaMedium", value)} hint="例：50, 60" />
                  <SweepField label="长期 EMA" value={sweepText.emaLong} onChange={(value) => updateSweepText("emaLong", value)} hint="例：100, 120" />
                  <SweepField label="反转过滤" value={sweepText.bottomEnabled} onChange={(value) => updateSweepText("bottomEnabled", value)} hint="开关：1=开启，0=关闭" />
                  <SweepField label="回撤观察日数" value={sweepText.bottomLookback} onChange={(value) => updateSweepText("bottomLookback", value)} hint="整数：20, 60, 120" />
                  <SweepField label="最小回撤 %" value={sweepText.bottomDrawdownPct} onChange={(value) => updateSweepText("bottomDrawdownPct", value)} hint="例：15, 20, 30" />
                  <SweepField label="确认突破日数" value={sweepText.bottomConfirmDays} onChange={(value) => updateSweepText("bottomConfirmDays", value)} hint="整数：2, 3, 5" />

                  <h3 className="sweep-group-title">持仓、资金与交易成本</h3>
                  <SweepField label="持有交易日" value={sweepText.holdingDays} onChange={(value) => updateSweepText("holdingDays", value)} hint="整数：1, 2, 3" />
                  <SweepField label="每日入选数" value={sweepText.maxDailyEntries} onChange={(value) => updateSweepText("maxDailyEntries", value)} hint="整数：3, 5" />
                  <SweepField label="最大持仓数" value={sweepText.maxPositions} onChange={(value) => updateSweepText("maxPositions", value)} hint="整数：8, 10" />
                  <SweepField label="初始资金" value={sweepText.initialCapital} onChange={(value) => updateSweepText("initialCapital", value)} hint="例：500000, 1000000" />
                  <SweepField label="佣金率" value={sweepText.commissionRate} onChange={(value) => updateSweepText("commissionRate", value)} hint="小数：0.00025" />
                  <SweepField label="最低佣金" value={sweepText.minimumCommission} onChange={(value) => updateSweepText("minimumCommission", value)} hint="例：5" />
                  <SweepField label="印花税率" value={sweepText.stampDutyRate} onChange={(value) => updateSweepText("stampDutyRate", value)} hint="小数：0.0005" />
                  <SweepField label="滑点（bp）" value={sweepText.slippageBps} onChange={(value) => updateSweepText("slippageBps", value)} hint="例：5, 10, 20" />
                </div>
                <div className="optimizer-footer">
                  <label className="metric-select"><span>排序目标</span><select value={metric} onChange={(event) => setMetric(event.target.value as OptimizationMetric)}>
                    <option value="calmar">Calmar（推荐）</option>
                    <option value="annualizedReturnPct">年化收益</option>
                    <option value="totalReturnPct">总收益</option>
                    <option value="sharpe">Sharpe</option>
                    <option value="winRatePct">胜率</option>
                  </select></label>
                  {!running ? <button className="primary-button" type="button" onClick={runOptimization}>开始遍历</button> : <button className="stop-button" type="button" onClick={stopOptimization}>{optimizationJob?.cancelRequested ? "正在取消…" : "停止遍历"}</button>}
                </div>
                {running && <>
                  <div className="progress-row"><div><i style={{ width: `${progress}%` }} /></div><span>{progress.toFixed(0)}%</span></div>
                  {optimizationJob && <div className="job-progress-detail">
                    <span>任务 {optimizationJob.id.slice(0, 8)}</span>
                    <span>{optimizationJob.processedCount}/{optimizationJob.totalCount} 已处理</span>
                    <span>{optimizationJob.successCount} 成功</span>
                    <span>{optimizationJob.failedCount} 失败</span>
                    <span>{optimizationJob.status === "queued" ? "等待执行" : optimizationJob.cancelRequested ? "等待取消" : "后台运行中"}</span>
                  </div>}
                </>}
              </section>

              {best && <section className="best-card">
                <div><span>当前最佳 · {metric}</span><strong>{number2.format(metricValue(best, metric))}</strong></div>
                <ParameterChips params={best.params} keys={displayedResultParameterKeys} />
                <button type="button" onClick={() => applyResult(best)}>应用并查看明细</button>
              </section>}

              {autoResults.length > 0 && <section className="panel ranking-panel">
                <div className="panel-heading"><div><span className="eyebrow">TOP 50</span><h2>参数组合排名</h2></div><span className="muted">仅展示本次遍历前50组</span></div>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>#</th><th>本次遍历参数</th><th>年化</th><th>回撤</th><th>Calmar</th><th>交易数</th><th /></tr></thead>
                    <tbody>{autoResults.map((result, index) => <tr key={`${index}-${result.params.priceMin}-${result.params.volumeRatio}-${result.params.holdingDays}`}>
                      <td className="rank-cell">{index + 1}</td><td className="parameter-combo-cell"><ParameterChips params={result.params} keys={displayedResultParameterKeys} /></td><td className={classFor(result.metrics.annualizedReturnPct)}>{result.metrics.annualizedReturnPct.toFixed(2)}%</td><td className="metric-bad">{result.metrics.maxDrawdownPct.toFixed(2)}%</td><td>{result.metrics.calmar.toFixed(2)}</td><td>{result.metrics.tradeCount}</td><td><button className="table-action" type="button" onClick={() => applyResult(result)}>查看</button></td>
                    </tr>)}</tbody>
                  </table>
                </div>
              </section>}

              {!running && !autoResults.length && <section className="empty-state panel"><span>AUTO SEARCH</span><h2>设置候选值，遍历所有有效组合</h2><p>{dataSource === "tdx" ? "真实日线由后台逐组计算并保存检查点，不限制组合数量。" : "演示/CSV模式最多运行5000组。"}结果可按Calmar、收益、Sharpe或胜率排序。</p></section>}
            </div>
          )}

          {tab === "history" && (
            <section className="panel history-panel">
              <div className="panel-heading">
                <div><span className="eyebrow">LOCAL HISTORY</span><h2>本地回测历史</h2></div>
                <div className="history-heading-actions">
                  <span>保存在 data/app_state.sqlite3，不使用浏览器缓存</span>
                  <button type="button" disabled={storageBusy} onClick={() => void refreshHistory()}>刷新</button>
                </div>
              </div>
              {historyItems.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>时间</th><th>模式</th><th>数据</th><th>区间</th><th>总收益</th><th>最大回撤</th><th>Calmar</th><th>交易数</th><th>说明</th><th /></tr>
                    </thead>
                    <tbody>
                      {historyItems.map((item) => (
                        <tr key={item.id}>
                          <td>{new Date(item.createdAt).toLocaleString("zh-CN")}</td>
                          <td>{item.mode === "manual" ? "手动回测" : "自动遍历"}</td>
                          <td>{item.source === "tdx" ? "TDX" : item.source === "csv" ? "CSV" : "演示"}</td>
                          <td>{item.startDate ?? "—"}～{item.endDate ?? "—"}</td>
                          <td className={classFor(item.metrics.totalReturnPct)}>{item.metrics.totalReturnPct.toFixed(2)}%</td>
                          <td className="metric-bad">{item.metrics.maxDrawdownPct.toFixed(2)}%</td>
                          <td>{item.metrics.calmar.toFixed(2)}</td>
                          <td>{item.metrics.tradeCount}</td>
                          <td>{item.mode === "optimization" ? `${item.summary.completedCount ?? 0}/${item.summary.combinationCount ?? 0}组` : item.summary.dataName ?? "—"}</td>
                          <td>
                            <div className="history-actions">
                              <button type="button" disabled={storageBusy} onClick={() => viewHistory(item)}>查看</button>
                              <button type="button" disabled={storageBusy} onClick={() => void restoreHistory(item)}>恢复参数</button>
                              <button className="danger" type="button" disabled={storageBusy} onClick={() => removeHistory(item)}>删除</button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="history-empty">
                  <strong>还没有回测历史</strong>
                  <span>运行手动回测或自动遍历后会自动保存到本地。</span>
                </div>
              )}
            </section>
          )}
        </section>
      </div>
    </main>
  );
}

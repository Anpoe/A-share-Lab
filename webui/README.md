# A股策略实验室 WebUI

第一阶段功能：调试入场筛选条件，并用“买入后持有 N 个交易日、下一可交易日开盘卖出”作为临时出场规则。

## 启动

在当前目录运行：

```powershell
npm install
npm run dev
```

然后打开 `http://localhost:3000`。也可以双击工作区根目录的 `启动WebUI.cmd`。

## 两种模式

- **手动回测**：调整左侧参数并运行单组回测，查看资金曲线、指标和逐笔交易。
- **自动遍历**：为关键参数输入多个候选值，程序生成全部有效组合，逐组回测并按 Calmar、收益、Sharpe 或胜率排序。

手动和自动模式使用同一个回测引擎。自动结果可以一键应用到手动页面查看明细。

## TDX真实行情

工作区根目录中的 `hsjday.zip` 是默认真实行情源。双击 `启动WebUI.cmd` 后，页面会连接本地数据服务：

- 第一次点击“导入 hsjday.zip”会建立 DuckDB 本地缓存；
- 后续直接点击“使用TDX真实日线”；
- 可以设置真实数据回测的开始与结束日期；
- 手动回测和自动遍历都会在本地服务中计算，不把1800万行行情发送到浏览器；
- 换用新数据包后，重新点击导入即可更新缓存。

TDX日线包不包含历史ST名称和历史市值，因此当前真实数据模式不会执行ST过滤，且不允许开启市值筛选。涨跌停和一字板根据日线价格及不同板块规则近似判断。

## CSV 数据格式

必需列：

```text
date,symbol,open,high,low,close,volume
```

推荐补充：

```text
amount,market_cap_yi,st,limit_up,suspended,can_buy,can_sell
```

- `date`：`YYYY-MM-DD` 或 `YYYYMMDD`。
- `symbol`：股票代码。
- `market_cap_yi`：当日历史市值，单位亿元。
- 布尔列接受 `1/0`、`true/false`、`是/否`。
- 缺少 `amount` 时使用 `volume × close` 近似。
- 缺少 `can_buy`、`can_sell` 时默认可成交。

## 当前成交时序

1. T 日收盘后筛选。
2. T+1 日开盘按成交额排序买入。
3. `holdingDays=1` 表示买入后的下一个交易日开盘卖出。
4. 买卖价格加入滑点，交易扣除佣金及卖出印花税。
5. `suspended` 或 `can_sell=false` 时延迟到下一可卖日。

内置演示数据不是真实行情，只用于确认页面和计算流程。

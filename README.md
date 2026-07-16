# A-share Lab

一个面向个人研究的本地 A 股日线回测实验室，支持 WebUI 手动调参、参数组合遍历，以及通达信沪深京日线完整包导入。

> 当前阶段聚焦入场条件验证。策略在 T 日收盘产生信号、T+1 日开盘买入，并在持有 N 个交易日后开盘卖出。正式止盈止损规则将在后续阶段加入。

## 功能

- WebUI 手动调整价格、涨幅、成交量、效率指标、EMA、仓位和持有期参数
- 自动生成参数笛卡尔积，并按 Calmar、年化收益、总收益、Sharpe 或胜率排名
- 导入通达信 `hsjday.zip` 沪深京日线完整包
- 使用 DuckDB 在本地缓存约千万级日线，不把原始行情发送到浏览器
- 模拟 T+1、交易费用、印花税、滑点、一字涨停买不到和一字跌停卖不出
- 输出资金曲线、最大回撤、胜率、盈亏因子和逐笔交易记录
- 将命名参数预设和回测历史保存到本地 SQLite，而不是浏览器缓存
- 保留 CSV 与内置演示数据，便于排查计算逻辑

## 界面与计算架构

```text
通达信 hsjday.zip
        │
        ▼
Python / FastAPI 数据服务
        │
        ▼
DuckDB 本地行情缓存
        │
        ├── 单组真实回测
        └── 参数组合遍历
                │
                ▼
          Next.js WebUI
```

行情、数据库和参数计算均保留在用户电脑上。参数预设与回测历史保存在 `data/app_state.sqlite3`，重新导入行情不会覆盖；仓库不包含任何证券行情或个人回测记录。

## 本地预设与历史记录

- 在左侧“本地参数预设”中输入名称，可以保存当前全部筛选、仓位、费用和持有期参数。
- 点击已保存的预设即可恢复参数；同名保存会更新原预设。
- 每次手动回测完成后，程序自动保存完整指标、资金曲线和逐笔交易。
- 每次自动遍历完成后，程序保存任务摘要、最佳指标和前 50 名组合。
- 顶部“历史记录”页面支持查看结果、恢复参数和删除记录。

这些内容写入 `data/app_state.sqlite3`，不使用 `localStorage`、Cookie 或浏览器缓存。该文件已被 `.gitignore` 排除，不会意外提交到 GitHub。备份项目时可单独复制该文件。

## 环境要求

- Windows 10/11（主要测试环境）
- Python 3.11 或更高版本
- Node.js 22.13 或更高版本
- npm
- 至少 6GB 可用磁盘空间用于完整日线包和本地数据库

## 安装

克隆仓库：

```powershell
git clone https://github.com/Anpoe/A-share-Lab.git
cd A-share-Lab
```

Windows PowerShell 一键安装：

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

也可以手动安装：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\backend\requirements.txt
cd webui
npm install
```

macOS / Linux 可分别使用 `.venv/bin/python`，然后在两个终端中启动后端和前端。

## 准备通达信数据

1. 打开[通达信个人行情数据页面](https://www.tdx.com.cn/article/vipdata.html)。
2. 下载“沪深京日线数据完整包”。
3. 将文件命名为 `hsjday.zip`，放到仓库根目录。
4. 启动程序后，点击页面中的“导入 hsjday.zip”。

首次导入会把压缩包解析为 `data/tdx/market.duckdb`。根据电脑性能，通常需要数分钟，并额外占用数GB磁盘。数据库与压缩包均已被 `.gitignore` 排除。

## 启动

Windows PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

也可以双击 `启动WebUI.cmd`。页面默认地址：

```text
http://localhost:3000
```

手动启动：

```powershell
# 终端 1
.\.venv\Scripts\python.exe .\backend\tdx_service.py serve

# 终端 2
cd webui
npm run dev
```

## CSV 格式

最小字段：

```csv
date,symbol,open,high,low,close,volume
2026-01-05,000001,10.00,10.80,9.90,10.50,1000000
```

可选字段：

```text
amount,market_cap_yi,st,limit_up,suspended,can_buy,can_sell
```

详细说明见 [webui/README.md](webui/README.md)。

## 真实数据模式限制

- 通达信日线完整包不包含历史每日 ST 名称，因此当前 TDX 模式不执行 ST 过滤。
- 日线包不包含历史股本和市值，当前不能在 TDX 模式中启用市值筛选。
- 涨跌停与一字板按照日线价格、代码板块和历史规则近似判断，不等同于逐笔委托队列。
- 当前成交量均线支持 5、10、20 日；效率回看支持 5、10、15、20、30 日；EMA 支持 10、20、50、60、100、120 日。
- 自动遍历可以产生严重的历史过拟合。应使用样本外区间、成本压力测试和参数稳定区域评估结果。

## 测试

```powershell
# Python 数据解析测试
.\.venv\Scripts\python.exe -m unittest discover -s backend -p "test_*.py"

# WebUI 回测引擎测试、类型检查和生产构建
cd webui
npm test
npm run typecheck
npm run build
```

## 项目结构

```text
backend/                 TDX解析、DuckDB缓存、真实数据回测与本地保存API
webui/app/               WebUI页面与样式
webui/lib/backtest.ts    CSV/演示数据浏览器回测引擎
webui/tests/             前端回测逻辑测试
A股回测程序完整方案.md     策略设计与开发路线
setup.ps1                Windows依赖安装
start.ps1                Windows启动脚本
```

## 免责声明

本项目仅用于学习、研究和软件测试，不构成任何投资建议、收益承诺或交易指令。历史回测结果不代表未来表现。使用者应自行核验数据质量、交易规则、费用和成交假设，并独立承担投资风险。

## License

[MIT](LICENSE)

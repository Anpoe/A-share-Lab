@echo off
chcp 65001 >nul
cd /d "%~dp0webui"
echo 正在启动 A股策略实验室...
echo 启动成功后请访问 http://localhost:3000
if not exist "%~dp0.venv\Scripts\python.exe" (
  echo 缺少本地数据服务环境，请先联系 Codex 完成初始化。
  pause
  exit /b 1
)
start "" /B "%~dp0.venv\Scripts\python.exe" "%~dp0backend\tdx_service.py" serve
timeout /t 2 /nobreak >nul
npm run dev
pause

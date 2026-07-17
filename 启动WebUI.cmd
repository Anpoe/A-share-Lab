@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 A股策略实验室...
echo 启动成功后请访问 http://localhost:3000
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
if errorlevel 1 (
  echo.
  echo 启动失败，请查看上方错误以及 data\logs 目录。
)
pause

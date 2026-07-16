$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$venvPython = Join-Path $root ".venv\Scripts\python.exe"

if (-not (Test-Path $venvPython)) {
    Write-Host "[1/3] Creating Python virtual environment..."
    python -m venv (Join-Path $root ".venv")
}

Write-Host "[2/3] Installing Python dependencies..."
& $venvPython -m pip install -r (Join-Path $root "backend\requirements.txt")

Write-Host "[3/3] Installing WebUI dependencies..."
Push-Location (Join-Path $root "webui")
try {
    npm install
} finally {
    Pop-Location
}

Write-Host "Setup complete. Place hsjday.zip in the repository root, then run .\start.ps1"

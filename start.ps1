$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = Join-Path $root ".venv\Scripts\python.exe"

if (-not (Test-Path $python)) {
    throw "Python environment is missing. Run .\setup.ps1 first."
}
$backend = Start-Process `
    -FilePath $python `
    -ArgumentList @((Join-Path $root "backend\tdx_service.py"), "serve") `
    -WorkingDirectory $root `
    -WindowStyle Hidden `
    -PassThru

try {
    Start-Sleep -Seconds 2
    Push-Location (Join-Path $root "webui")
    try {
        npm run dev
    } finally {
        Pop-Location
    }
} finally {
    if (-not $backend.HasExited) {
        Stop-Process -Id $backend.Id -Force -ErrorAction SilentlyContinue
    }
}

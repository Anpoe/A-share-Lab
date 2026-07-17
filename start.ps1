$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = Join-Path $root ".venv\Scripts\python.exe"
$logDir = Join-Path $root "data\logs"
$stdoutLog = Join-Path $logDir "backend-stdout.log"
$stderrLog = Join-Path $logDir "backend-stderr.log"
$backend = $null
$startedBackend = $false

function Test-BackendHealth {
    try {
        $response = Invoke-RestMethod "http://127.0.0.1:8001/api/health" -TimeoutSec 2
        return $response.status -eq "ok"
    } catch {
        return $false
    }
}

if (-not (Test-Path $python)) {
    throw "Python environment is missing. Run .\setup.ps1 first."
}

if (Test-BackendHealth) {
    Write-Host "The local data service is already running; reusing it."
} else {
    $listener = Get-NetTCPConnection -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
        throw "Port 8001 is occupied by an unhealthy process. Close it and retry."
    }
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $backend = Start-Process `
        -FilePath $python `
        -ArgumentList @((Join-Path $root "backend\tdx_service.py"), "serve") `
        -WorkingDirectory $root `
        -WindowStyle Hidden `
        -RedirectStandardOutput $stdoutLog `
        -RedirectStandardError $stderrLog `
        -PassThru
    $startedBackend = $true

    $healthy = $false
    for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
        if ($backend.HasExited) {
            $details = if (Test-Path $stderrLog) { Get-Content -Raw $stderrLog } else { "No error log was written." }
            throw "The local data service failed to start: $details"
        }
        if (Test-BackendHealth) {
            $healthy = $true
            break
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $healthy) {
        Stop-Process -Id $backend.Id -Force -ErrorAction SilentlyContinue
        throw "The local data service did not become healthy within 15 seconds. See data\logs\backend-stderr.log."
    }
    Write-Host "The local data service is ready; optimization jobs can resume from checkpoints."
}

try {
    Push-Location (Join-Path $root "webui")
    try {
        npm run dev
    } finally {
        Pop-Location
    }
} finally {
    if ($startedBackend -and $backend -and -not $backend.HasExited) {
        Stop-Process -Id $backend.Id -Force -ErrorAction SilentlyContinue
    }
}

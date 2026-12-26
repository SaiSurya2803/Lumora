$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Creating Python virtual environment..."
    python -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r backend\requirements-local.txt
}

if (-not (Test-Path "frontend\node_modules")) {
    Write-Host "Installing frontend packages..."
    Push-Location frontend
    npm.cmd install
    Pop-Location
}

Write-Host "Starting ExamPilot backend on http://127.0.0.1:8000 ..."
$Backend = Start-Process -FilePath "$Root\.venv\Scripts\python.exe" `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000", "--app-dir", "backend" `
    -PassThru -NoNewWindow

Write-Host "Starting ExamPilot frontend on http://localhost:5173 ..."
$Frontend = Start-Process -FilePath "cmd.exe" `
    -ArgumentList "/c", "cd /d `"$Root\frontend`" && npm.cmd run dev" `
    -PassThru -NoNewWindow

Write-Host ""
Write-Host "ExamPilot is running!" -ForegroundColor Green
Write-Host "  Open: http://localhost:5173"
Write-Host "  Press Ctrl+C to stop both servers."

try {
    Wait-Process -Id $Backend.Id, $Frontend.Id
} finally {
    if (-not $Backend.HasExited) { Stop-Process -Id $Backend.Id -Force -ErrorAction SilentlyContinue }
    if (-not $Frontend.HasExited) { Stop-Process -Id $Frontend.Id -Force -ErrorAction SilentlyContinue }
}

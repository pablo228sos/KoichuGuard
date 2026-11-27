$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Set-Location $project
if (-not (Test-Path 'frontend\dist\index.html')) { throw 'Build missing. Run .\scripts\setup.ps1 first.' }
if (-not (Test-Path '.venv\Scripts\python.exe')) { throw 'Python environment missing. Run setup.ps1 first.' }
Write-Host 'KoichuGuard at http://127.0.0.1:8000'
& '.venv\Scripts\python.exe' -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000

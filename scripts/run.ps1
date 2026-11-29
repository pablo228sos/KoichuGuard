param([ValidateRange(1, 65535)][int]$Port = 8000, [string]$TagAddress, [switch]$LaptopLocation)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Set-Location $project
if (-not (Test-Path 'frontend\dist\index.html')) { throw 'Build missing. Run .\scripts\setup.ps1 first.' }
if (-not (Test-Path '.venv\Scripts\python.exe')) { throw 'Python environment missing. Run setup.ps1 first.' }
if ($LaptopLocation) { $env:KOICHUGUARD_LAPTOP_LOCATION = '1' }
if ($TagAddress) {
    $env:KOICHUGUARD_TAG_ADDRESS = $TagAddress
} elseif (-not $env:KOICHUGUARD_TAG_ADDRESS -and (Test-Path -LiteralPath '.env.tag-address' -PathType Leaf)) {
    $env:KOICHUGUARD_TAG_ADDRESS = (Get-Content -LiteralPath '.env.tag-address' -Raw).Trim()
}
if (Test-Path -LiteralPath '.env.telegram' -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath '.env.telegram') {
        if ($line -match '^(KOICHUGUARD_TELEGRAM_BOT_TOKEN|KOICHUGUARD_TELEGRAM_CHAT_ID)=(\S+)$') {
            if (-not [Environment]::GetEnvironmentVariable($Matches[1], 'Process')) {
                [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
            }
        }
    }
    if (-not $env:KOICHUGUARD_TELEGRAM_ENABLED -and $env:KOICHUGUARD_TELEGRAM_BOT_TOKEN -and $env:KOICHUGUARD_TELEGRAM_CHAT_ID) {
        $env:KOICHUGUARD_TELEGRAM_ENABLED = '1'
    }
}
Write-Host "KoichuGuard at http://127.0.0.1:$Port"
& '.venv\Scripts\python.exe' -m uvicorn backend.app.main:app --host 127.0.0.1 --port $Port

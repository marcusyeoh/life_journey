param(
  [string]$ServerUrl = 'https://lifejourneypickleball.com',
  [string]$WorkerName = 'Windows Ryzen 7',
  [int]$AnalyticsThreads = 6,
  [int]$FfmpegThreads = 4
)

$ErrorActionPreference = 'Stop'
$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$VenvDir = Join-Path $RepoDir '.venv_analytics'
$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
$ReqFile = Join-Path $RepoDir 'analytics_engine\requirements.txt'
$EnvWorker = Join-Path $RepoDir '.env.worker'
$TaskName = 'LifeJourneyAnalyticsWorker'
$VbsPath = Join-Path $PSScriptRoot 'launch_worker_hidden.vbs'

Write-Host "1/4 Checking Python virtual environment at $VenvDir..."
if (-not (Test-Path $VenvPython)) {
  & python -m venv $VenvDir
  if ($LASTEXITCODE -ne 0) { throw "Failed to create Python venv at $VenvDir" }
}

$needInstall = $true
try {
  & $VenvPython -c "import numpy, onnxruntime, cv2, imageio_ffmpeg; print('OK', onnxruntime.__version__)" 2>$null
  if ($LASTEXITCODE -eq 0) { $needInstall = $false }
} catch {
  $needInstall = $true
}

if ($needInstall) {
  Write-Host "2/4 Installing analytics_engine/requirements.txt into .venv_analytics..."
  & $VenvPython -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed" }
  & $VenvPython -m pip install -r $ReqFile
  if ($LASTEXITCODE -ne 0) { throw "pip install requirements failed" }
} else {
  Write-Host "2/4 Python dependencies already installed."
}

& $VenvPython -c "import numpy, onnxruntime, cv2, imageio_ffmpeg; print('Python runtime verified:', onnxruntime.__version__, imageio_ffmpeg.get_ffmpeg_exe())"
if ($LASTEXITCODE -ne 0) { throw "Python verification import failed" }

Write-Host "3/4 Checking .env.worker..."
$secret = $null
if (Test-Path $EnvWorker) {
  $existing = Get-Content $EnvWorker -Raw
  if ($existing -match '(?m)^ANALYTICS_WORKER_SECRET=(.+)$') {
    $secret = $matches[1].Trim()
  }
}

if (-not $secret) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $secret = ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLower()
  $envContent = @(
    "ANALYTICS_SERVER_URL=$ServerUrl"
    "ANALYTICS_WORKER_SECRET=$secret"
    "WORKER_NAME=$WorkerName"
    "ANALYTICS_THREADS=$AnalyticsThreads"
    "FFMPEG_THREADS=$FfmpegThreads"
  ) -join "`r`n"
  Set-Content -Path $EnvWorker -Value ($envContent + "`r`n") -Encoding UTF8
  Write-Host "Created new .env.worker with generated ANALYTICS_WORKER_SECRET."
} else {
  Write-Host "Reusing existing ANALYTICS_WORKER_SECRET from .env.worker."
}

Write-Host "4/4 Registering Scheduled Task '$TaskName' (AtLogon, hidden background)..."
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$VbsPath`"" -WorkingDirectory $RepoDir
$trigger = New-ScheduledTaskTrigger -AtLogon -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null

Write-Host ""
Write-Host "Windows Worker Setup Complete!"
Write-Host "Add these two lines to your GitHub ENV_FILE secret (and EC2 .env) to enable remote offload:"
Write-Host "  ANALYTICS_EXECUTION_MODE=remote"
Write-Host "  ANALYTICS_WORKER_SECRET=$secret"

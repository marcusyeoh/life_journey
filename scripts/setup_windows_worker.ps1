param(
  [string]$ServerUrl = 'https://lifejourneypickleball.com',
  [string]$WorkerName = 'Windows Ryzen 7',
  [int]$AnalyticsThreads = 6,
  [int]$FfmpegThreads = 4,
  [switch]$Gpu,
  [string]$WorkerSecret = ''
)

$ErrorActionPreference = 'Stop'
$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$VenvDir = Join-Path $RepoDir '.venv_analytics'
$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
$ReqRel = if ($Gpu) { 'analytics_engine\requirements-gpu.txt' } else { 'analytics_engine\requirements.txt' }
$ReqFile = Join-Path $RepoDir $ReqRel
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
  if ($Gpu) {
    $provCheck = & $VenvPython -c "import numpy, onnxruntime, cv2, imageio_ffmpeg; print(','.join(onnxruntime.get_available_providers()))" 2>$null
    if ($LASTEXITCODE -eq 0 -and $provCheck -match 'CUDAExecutionProvider') {
      $needInstall = $false
    }
  } else {
    & $VenvPython -c "import numpy, onnxruntime, cv2, imageio_ffmpeg; print('OK', onnxruntime.__version__)" 2>$null
    if ($LASTEXITCODE -eq 0) { $needInstall = $false }
  }
} catch {
  $needInstall = $true
}

if ($needInstall) {
  Write-Host "2/4 Installing $(Split-Path -Leaf $ReqFile) into .venv_analytics..."
  & $VenvPython -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed" }
  if ($Gpu) {
    # onnxruntime and onnxruntime-gpu conflict if both remain installed in site-packages
    & $VenvPython -m pip uninstall -y onnxruntime 2>$null | Out-Null
  }
  & $VenvPython -m pip install -r $ReqFile
  if ($LASTEXITCODE -ne 0) { throw "pip install requirements failed" }
} else {
  Write-Host "2/4 Python dependencies already installed."
}

$verifyScript = "import numpy, onnxruntime, cv2, imageio_ffmpeg; print('Python runtime verified:', onnxruntime.__version__, 'providers:', onnxruntime.get_available_providers(), 'ffmpeg:', imageio_ffmpeg.get_ffmpeg_exe())"
& $VenvPython -c $verifyScript
if ($LASTEXITCODE -ne 0) { throw "Python verification import failed" }

Write-Host "3/4 Checking .env.worker..."
$providedSecret = $WorkerSecret.Trim()
$secret = $null
if (Test-Path $EnvWorker) {
  $existing = Get-Content $EnvWorker -Raw
  if ($existing -match '(?m)^ANALYTICS_WORKER_SECRET=(.+)$') {
    $secret = $matches[1].Trim()
  }
}

$shouldWriteEnv = $false
if ($providedSecret) {
  $secret = $providedSecret
  $shouldWriteEnv = $true
} elseif (-not $secret) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $secret = ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLower()
  $shouldWriteEnv = $true
}

if ($shouldWriteEnv) {
  $lines = @(
    "ANALYTICS_SERVER_URL=$ServerUrl"
    "ANALYTICS_WORKER_SECRET=$secret"
    "WORKER_NAME=$WorkerName"
    "ANALYTICS_THREADS=$AnalyticsThreads"
    "FFMPEG_THREADS=$FfmpegThreads"
  )
  if ($Gpu) {
    $lines += "ANALYTICS_ORT_DEVICE=auto"
    $lines += "ANALYTICS_FFMPEG_ENCODER=auto"
  }
  Set-Content -Path $EnvWorker -Value (($lines -join "`r`n") + "`r`n") -Encoding UTF8
  if ($providedSecret) {
    Write-Host "Saved .env.worker using the provided ANALYTICS_WORKER_SECRET for '$WorkerName'."
  } else {
    Write-Host "Created new .env.worker with generated ANALYTICS_WORKER_SECRET."
  }
} else {
  if ($Gpu -and (Test-Path $EnvWorker)) {
    $existingLines = Get-Content $EnvWorker
    $updated = $false
    if (-not ($existingLines -match '^ANALYTICS_ORT_DEVICE=')) {
      Add-Content -Path $EnvWorker -Value 'ANALYTICS_ORT_DEVICE=auto' -Encoding UTF8
      $updated = $true
    }
    if (-not ($existingLines -match '^ANALYTICS_FFMPEG_ENCODER=')) {
      Add-Content -Path $EnvWorker -Value 'ANALYTICS_FFMPEG_ENCODER=auto' -Encoding UTF8
      $updated = $true
    }
    if ($updated) { Write-Host "Added GPU auto-detect settings to existing .env.worker." }
  }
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
if ($providedSecret) {
  Write-Host "Start the background worker anytime with:"
  Write-Host "  powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action start"
} else {
  Write-Host "Add these two lines to your GitHub ENV_FILE secret (and EC2 .env) to enable remote offload:"
  Write-Host "  ANALYTICS_EXECUTION_MODE=remote"
  Write-Host "  ANALYTICS_WORKER_SECRET=$secret"
}

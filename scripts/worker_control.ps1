param(
  [ValidateSet('status', 'start', 'stop', 'restart', 'logs')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$LogFile = Join-Path $RepoDir 'analytics_worker.log'
$VbsPath = Join-Path $PSScriptRoot 'launch_worker_hidden.vbs'
$TaskName = 'LifeJourneyAnalyticsWorker'

function Get-WorkerProcesses {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
    $_.CommandLine -like '*analytics_worker.js*'
  }
}

switch ($Action) {
  'status' {
    $procs = @(Get-WorkerProcesses)
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Host "Scheduled Task : $(if ($task) { $task.State } else { 'Not registered' })"
    if ($procs.Count -gt 0) {
      foreach ($p in $procs) {
        Write-Host "Worker Process : RUNNING (PID $($p.ProcessId))"
      }
    } else {
      Write-Host "Worker Process : STOPPED"
    }
    if (Test-Path $LogFile) {
      Write-Host "--- Recent Log ---"
      Get-Content $LogFile -Tail 10
    }
  }
  'start' {
    $procs = @(Get-WorkerProcesses)
    if ($procs.Count -gt 0) {
      Write-Host "Worker already running (PID $($procs[0].ProcessId))."
      exit 0
    }
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
      Start-ScheduledTask -TaskName $TaskName
    } else {
      Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$VbsPath`"" -WorkingDirectory $RepoDir
    }
    Start-Sleep -Milliseconds 1500
    $after = @(Get-WorkerProcesses)
    if ($after.Count -gt 0) {
      Write-Host "Worker started cleanly (PID $($after[0].ProcessId))."
    } else {
      Write-Warning "Worker did not stay running; check $LogFile"
      if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 }
      exit 1
    }
  }
  'stop' {
    $procs = @(Get-WorkerProcesses)
    if ($procs.Count -eq 0) {
      Write-Host "Worker is not running."
      exit 0
    }
    foreach ($p in $procs) {
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
      Write-Host "Stopped worker PID $($p.ProcessId)."
    }
  }
  'restart' {
    & $PSCommandPath -Action stop
    Start-Sleep -Milliseconds 500
    & $PSCommandPath -Action start
  }
  'logs' {
    if (Test-Path $LogFile) {
      Get-Content $LogFile -Tail 40
    } else {
      Write-Host "No log file found at $LogFile"
    }
  }
}

# Pauses the Neon Odyssey runner.
#   .\tools\runner\pause.ps1 "reason"         finish the current story, then start no more
#   .\tools\runner\pause.ps1 "reason" -Now    also stop the story in progress immediately
# Resume with .\tools\runner\resume.ps1. To pause from GitHub instead, open any issue labeled pause-runner;
# closing it resumes.
param([string]$Reason = 'no reason given', [switch]$Now)

$Repo   = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$LogDir = Join-Path $Repo '_runner'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
"$(Get-Date -Format s) $Reason" | Out-File -FilePath (Join-Path $LogDir 'PAUSED') -Encoding utf8
Write-Host "Runner paused: $Reason"

if (-not $Now) {
    Write-Host 'A story in progress will be finished first. Use -Now to stop it as well.'
    exit 0
}

function Stop-Tree([int]$Id) {
    Get-CimInstance Win32_Process -Filter "ParentProcessId=$Id" | ForEach-Object { Stop-Tree $_.ProcessId }
    Stop-Process -Id $Id -Force -ErrorAction SilentlyContinue
}
$runners = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" |
    Where-Object { $_.CommandLine -like '*no-runner.ps1*-Work*' }
if (-not $runners) { Write-Host 'No story was in progress.'; exit 0 }
foreach ($r in $runners) { Stop-Tree $r.ProcessId }
Write-Host 'Stopped the story in progress. Its issue is still In Progress, and the checkout may be on a branch'
Write-Host 'with uncommitted changes; the runner will not start again until the tree is clean and on main.'

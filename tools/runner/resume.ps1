# Resumes the Neon Odyssey runner after pause.ps1. The next scheduled check (within 5 minutes) starts work.
# A pause set from GitHub (an open issue labeled pause-runner) is lifted by closing that issue.
$Repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$flag = Join-Path $Repo '_runner\PAUSED'
if (Test-Path $flag) { Remove-Item $flag; Write-Host 'Runner resumed.' } else { Write-Host 'The runner was not paused locally.' }

# Registers the Neon Odyssey runner in Windows Task Scheduler, checking every 5 minutes while you're logged on.
# Run once from PowerShell:  .\tools\runner\register-task.ps1
$Launcher = Join-Path $PSScriptRoot 'no-silent.vbs'

$action   = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$Launcher`""
$trigger  = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName 'Neon Odyssey Runner' -Action $action -Trigger $trigger -Settings $settings -Force

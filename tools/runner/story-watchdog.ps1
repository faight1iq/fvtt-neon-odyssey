# The runner's watchdog on a story session (CLAUDE.md, Runner watchdog).
# Dot-sourced by no-runner.ps1. These functions take plain values and call nothing,
# so they can be tested with fake times.

$WatchdogIdleMinutes = 30    # no sign of life this long: the session is hung
$WatchdogMaxMinutes  = 180   # one story never holds the queue longer than this
$WatchdogResult      = 'STOPPED BY WATCHDOG'

function Get-WatchdogDecision([datetime]$Started, [datetime]$Now, [datetime]$LastActivity, [bool]$ToolRunning,
                              [int]$IdleMinutes = $WatchdogIdleMinutes, [int]$MaxMinutes = $WatchdogMaxMinutes) {
    # Action: Continue (nothing due), Wait (a limit is reached but a pack build is working)
    # or Stop (stop the session and its process tree). Reason says which limit.
    if ($LastActivity -lt $Started) { $LastActivity = $Started }
    $total = ($Now - $Started).TotalMinutes
    $idle  = ($Now - $LastActivity).TotalMinutes
    $reason = $null
    if ($total -ge $MaxMinutes) { $reason = "the session has run $([int]$total) minutes (the limit is $MaxMinutes)" }
    elseif ($idle -ge $IdleMinutes) { $reason = "no activity for $([int]$idle) minutes (the limit is $IdleMinutes)" }
    if (-not $reason) { return [pscustomobject]@{ Action = 'Continue'; Reason = $null } }
    if ($ToolRunning) { return [pscustomobject]@{ Action = 'Wait'; Reason = "$reason, but a pack build is working" } }
    [pscustomobject]@{ Action = 'Stop'; Reason = $reason }
}

function Get-LatestTime([datetime[]]$Times) {
    # The newest of the activity signals (progress comment, commit, file write); $null when none.
    $Times | Where-Object { $_ -gt [datetime]::MinValue } | Sort-Object -Descending | Select-Object -First 1
}

function Add-ResumeNote([string]$Body, [string]$Branch) {
    # The story body gains one line naming the branch the stopped session left, replacing an earlier such line.
    $kept = @(($Body -split "\r?\n") | Where-Object { $_ -notmatch '^\*\*Resume:\*\*' })
    $text = ($kept -join "`n").TrimEnd()
    "$text`n`n**Resume:** the watchdog stopped an earlier session; its work is on branch ``$Branch`` (a WIP commit). Check it out and carry on from it."
}

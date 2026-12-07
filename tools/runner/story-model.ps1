# Which model the runner runs a story on, and when it escalates (CLAUDE.md, Models).
# Dot-sourced by no-runner.ps1. The functions take plain values and call nothing,
# except Invoke-StoryRun, which calls the script blocks it is handed.

$OpusLabel = 'opus'

function Get-LabelNames($Story) {
    @($Story.labels | ForEach-Object { if ($_ -is [string]) { $_ } else { $_.name } })
}

function Get-StoryModel($Story) {
    # Opus when the story has the opus label, otherwise Sonnet.
    if ((Get-LabelNames $Story) -contains $OpusLabel) { 'opus' } else { 'sonnet' }
}

function Get-StoryPrompt([int]$Number, [string]$Model) {
    # No double quotes: Windows PowerShell 5.1 splits native-command arguments at embedded quotes.
    "Work story #$Number from start to finish, following the Unattended runner section of CLAUDE.md. " +
    'Work only this story. ' +
    "This session runs on $Model; say so in one line of the closing note. " +
    'Your final line must be exactly RUNNER_CLOSED or RUNNER_BLOCKED.'
}

function Get-ClaudeArgs([int]$Number, [string]$Model, [string[]]$AllowedTools) {
    # The arguments the runner passes to claude for one story.
    @('-p', (Get-StoryPrompt $Number $Model), '--model', $Model, '--permission-mode', 'acceptEdits',
      '--allowedTools') + $AllowedTools
}

function Get-EscalationReason([string]$Model, [string]$Result, [int]$Code, $After) {
    # Why a session's outcome calls for a rerun on Opus, or $null. $After: the story after the session
    # (state OPEN or CLOSED, labels). Only a Sonnet session escalates; a story it closed is done.
    if ($Model -eq 'opus') { return $null }
    $state = "$($After.state)".ToUpper()
    if ($state -eq 'CLOSED') { return $null }
    $labels = Get-LabelNames $After
    if ($Result -eq 'STOPPED BY WATCHDOG') { return 'the Sonnet session was stopped by the watchdog' }
    if ($Code -ne 0) { return "the Sonnet session exited with an error (exit $Code)" }
    if ($Result -notmatch '^RUNNER_(CLOSED|BLOCKED)$') { return 'the Sonnet session ended without its result line' }
    if ($labels -contains 'needs-human') { return 'the Sonnet session left the story needs-human' }
    if ($labels -contains 'runner-stalled') { return 'the Sonnet session left the story runner-stalled' }
    if ($Result -eq 'RUNNER_CLOSED') { return 'the Sonnet session said RUNNER_CLOSED but the story is still open' }
    return $null
}

function Invoke-StoryRun($Story, [scriptblock]$Run, [scriptblock]$GetAfter, [scriptblock]$Escalate) {
    # Runs the story on its model; escalates once to Opus when Get-EscalationReason says so.
    # $Run: param($model) -> @{ Result; Code }. $GetAfter: -> the story's state and labels now.
    # $Escalate: param($reason) -> $true to rerun on Opus (it adds the label, comments and logs), $false if it can't.
    # (PowerShell names are case-insensitive: the session's outcome can't be called $run beside $Run.)
    $model = Get-StoryModel $Story
    $session = & $Run $model
    $reason = Get-EscalationReason $model $session.Result $session.Code (& $GetAfter)
    $escalated = $null
    if ($reason -and (& $Escalate $reason)) {
        $escalated = $reason
        $model = 'opus'
        $session = & $Run $model
    }
    [pscustomobject]@{ Model = $model; Result = $session.Result; Code = $session.Code; Escalated = $escalated }
}

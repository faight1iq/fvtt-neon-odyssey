# Neon Odyssey runner. Task Scheduler calls this with no arguments (launcher mode).
# Launcher: if no runner is working and the project is free, open one in -Work mode.
# Work mode: pick the next story with gh (no Claude tokens spent on choosing), start a FRESH
# Claude session for that one story, wait for it to finish, then repeat with a new session.
# Each story starts with an empty context, so earlier stories are never re-read.
# Logs go to _runner\ (git-ignored).
# Adapted from the Epekeina runner (faight-epekeina Tools/runner/epk-runner.ps1). Differences: Foundry, not Unity,
# makes the project busy (Foundry locks the compendium packs while it runs); no project board and no epic cap.
# Models (CLAUDE.md, Models): Sonnet by default, Opus for a story labeled opus, and a failed Sonnet session is
# escalated to Opus and run again (story-model.ps1).
# Queue (story-queue.ps1): each cycle it clears blocks whose reason is gone, turns order in words into After
# lines, and treats open stories none of which can run as a stall.
# -DryRun prints the queue upkeep it would do, whether the queue is stalled, and the claude command line for
# -StoryNumber <n> (or the next story); it changes nothing.
param([switch]$Work, [switch]$DryRun, [int]$StoryNumber)

$Repo       = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent   # the checkout (linked into Foundry Data\modules)
$GhRepo     = 'faight1iq/fvtt-neon-odyssey'
$MaxStories = 10   # safety cap per run
$Self       = $MyInvocation.MyCommand.Path
$LogDir     = Join-Path $Repo '_runner'

# Tools Claude may use unattended. Pack builds run through node/npm/npx.
$AllowedTools = @('Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(git:*)', 'Bash(gh:*)',
                  'Bash(node:*)', 'Bash(npm:*)', 'Bash(npx:*)', 'Bash(python:*)', 'Bash(py:*)', 'PowerShell')

# A runner held up this long for the same reason opens a GitHub issue labeled runner-stalled,
# so a blocked runner doesn't look like an idle one. The issue closes itself when work resumes.
$StallMinutes = 30
$StallFile    = Join-Path $LogDir 'stall.json'

# Labels that mean an unattended run must leave the story alone (CLAUDE.md).
$SkipLabels = @('blocked', 'needs-human', 'spike', 'deferred')

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
function Note($msg) { "$(Get-Date -Format s) $msg" | Out-File -FilePath (Join-Path $LogDir 'launcher.log') -Encoding utf8 -Append }

. (Join-Path $PSScriptRoot 'story-order.ps1')
. (Join-Path $PSScriptRoot 'story-model.ps1')
. (Join-Path $PSScriptRoot 'story-queue.ps1')
. (Join-Path $PSScriptRoot 'story-watchdog.ps1')

function Get-OpenIssues {
    # Every open issue is read, not only stories, because an After or Blocked by line can name any issue.
    @(gh issue list --repo $GhRepo --state open --json number,title,labels,body --limit 1000 | ConvertFrom-Json)
}

function Get-NextStory([int[]]$Exclude = @(), $Issues = $null) {
    if ($null -eq $Issues) { $Issues = Get-OpenIssues }
    Select-NextStory $Issues $SkipLabels $Exclude
}

function Set-IssueBody([int]$N, [string]$Body) {
    $file = Join-Path $LogDir "body-$N.md"
    [IO.File]::WriteAllText($file, $Body, (New-Object Text.UTF8Encoding $false))   # no BOM in the issue body
    gh issue edit $N --repo $GhRepo --body-file $file 2>&1 | Out-Null
    Remove-Item $file -ErrorAction SilentlyContinue
}

function Invoke-QueueUpkeep($Issues, [switch]$Plan) {
    # Clears the blocks whose reason is gone and turns order written in words into After lines, with no Claude
    # tokens. -Plan prints what it would do instead. Returns the issues as they stand after the changes.
    foreach ($u in @(Get-Unblocks $Issues $null)) {
        if ($Plan) { "Would unblock #$($u.Number): $($u.Message)"; continue }
        Set-IssueBody $u.Number $u.Body
        gh issue edit $u.Number --repo $GhRepo --remove-label blocked 2>&1 | Out-Null
        gh issue comment $u.Number --repo $GhRepo --body $u.Message 2>&1 | Out-Null
        Note "Unblocked #$($u.Number): $($u.Message)"
        $i = $Issues | Where-Object { [int]$_.number -eq $u.Number }
        $i.body = $u.Body
        $i.labels = @($i.labels | Where-Object { $_.name -ne 'blocked' })
    }
    foreach ($f in @(Get-OrderFixes $Issues)) {
        if (-not $f.Body) {
            $line = "#$($f.Number) has its order in words with no issue number, so it can't be ordered: $($f.Unresolved -join ' | ')"
            if ($Plan) { "Can't convert: $line"; continue }
            $reported = Join-Path $LogDir 'prose-order-reported.txt'
            if (-not ((Test-Path $reported) -and (Get-Content $reported) -contains "$($f.Number)")) {
                Note $line
                "$($f.Number)" | Out-File -FilePath $reported -Encoding ascii -Append
            }
            continue
        }
        $msg = "**Runner:** the order was written in words; added **After:** $(($f.Numbers | ForEach-Object { "#$_" }) -join ', ') so the runner holds this story until those close."
        if ($Plan) { "Would add to #$($f.Number): **After:** $(($f.Numbers | ForEach-Object { "#$_" }) -join ', ')"; continue }
        Set-IssueBody $f.Number $f.Body
        gh issue comment $f.Number --repo $GhRepo --body $msg 2>&1 | Out-Null
        Note "Added an After line to #$($f.Number) from its prose order."
        ($Issues | Where-Object { [int]$_.number -eq $f.Number }).body = $f.Body
    }
    if (-not $Plan) { , $Issues }
}

function Test-Paused {
    # Paused locally (tools\runner\pause.ps1 writes this file) or from GitHub
    # (any open issue labeled pause-runner, so the job can be paused from a phone).
    $flag = Join-Path $LogDir 'PAUSED'
    if (Test-Path $flag) { return "paused locally: $((Get-Content $flag -Raw).Trim())" }
    $issue = gh issue list --repo $GhRepo --label pause-runner --state open --json number,title --limit 1 |
        ConvertFrom-Json | Select-Object -First 1
    if ($issue) { return "paused by issue #$($issue.number) $($issue.title)" }
    return $null
}

function Test-FoundryRunning {
    # Foundry (the desktop app, or the Node server) holds a lock on every compendium pack in the checkout while it runs,
    # so a pack build would fail and a world read could catch it mid-write.
    [bool](Get-CimInstance Win32_Process -Filter "Name='FoundryVTT.exe' OR Name='Foundry Virtual Tabletop.exe' OR Name='node.exe'" |
        Where-Object { $_.Name -ne 'node.exe' -or ($_.CommandLine -and $_.CommandLine -match '(?i)foundry.*main\.(m?js)') })
}

function Test-ProjectBusy {
    # Returns $null when the project is free, otherwise Key (for stall tracking), Reason, Detail and Fix.
    if (Test-FoundryRunning) {
        return [pscustomobject]@{ Key = 'foundry'; Reason = 'Foundry is running'; Detail = '';
            Fix = 'Close Foundry on the PC (it locks the compendium packs).' }
    }
    # Uncommitted changes to tracked files: someone is working here by hand, or Foundry rewrote pack files.
    $dirty = git -C $Repo status --porcelain --untracked-files=no
    if ($dirty) {
        return [pscustomobject]@{ Key = 'dirty'; Reason = 'the working tree has uncommitted changes';
            Detail = (($dirty | ForEach-Object { '- `' + $_.Trim() + '`' }) -join "`n");
            Fix = 'Commit or revert these files on the PC.' }
    }
    $branch = git -C $Repo rev-parse --abbrev-ref HEAD
    if ($branch -ne 'main') {
        return [pscustomobject]@{ Key = "branch:$branch"; Reason = "the checkout is on $branch, not main"; Detail = '';
            Fix = 'Check out main on the PC.' }
    }
    return $null
}

function Update-Stall($Busy) {
    # Tracks how long the runner has been held up for one reason. After $StallMinutes it opens a
    # runner-stalled issue; when the reason clears (or changes) it closes that issue with a comment.
    $state = $null
    if (Test-Path $StallFile) { try { $state = Get-Content $StallFile -Raw | ConvertFrom-Json } catch { $state = $null } }

    if ($state -and (-not $Busy -or $state.key -ne $Busy.Key)) {
        if ($state.issue) {
            $msg = 'The runner is free to work again.'
            if ($Busy) { $msg = "The runner is no longer held up for this reason (now: $($Busy.Reason))." }
            gh issue close $state.issue --repo $GhRepo --comment $msg 2>&1 | Out-Null
            Note "Stall cleared; closed #$($state.issue)."
        }
        Remove-Item $StallFile -ErrorAction SilentlyContinue
        $state = $null
    }
    if (-not $Busy) { return }
    # Foundry open is normal while John plays or preps; it is logged but never opens an issue.
    if ($Busy.Key -eq 'foundry') { return }

    if (-not $state) { $state = [pscustomobject]@{ key = $Busy.Key; since = (Get-Date -Format s); issue = $null } }
    $minutes = ((Get-Date) - [datetime]$state.since).TotalMinutes
    if (-not $state.issue -and $minutes -ge $StallMinutes) {
        $body = @(
            "The Neon Odyssey runner has not started any work since $($state.since) because $($Busy.Reason).",
            '', $Busy.Detail, '',
            "**To fix:** $($Busy.Fix)",
            '', 'This issue closes itself on the next check after the cause is gone (checks run every 5 minutes).'
        ) -join "`n"
        $bodyFile = Join-Path $LogDir 'stall-body.md'
        $body | Out-File -FilePath $bodyFile -Encoding utf8
        # No double quotes in the title: Windows PowerShell 5.1 splits native-command arguments at embedded quotes.
        $url = gh issue create --repo $GhRepo --title "Runner stalled: $($Busy.Reason)" --label runner-stalled --body-file $bodyFile 2>&1
        if ($LASTEXITCODE -eq 0) { $state.issue = [int](($url | Out-String).Trim() -replace '.*/', ''); Note "Stalled; opened $url" }
        else { Note "Stalled, but opening the issue failed: $url" }
    }
    $state | ConvertTo-Json | Out-File -FilePath $StallFile -Encoding utf8
}

function Format-CommandLine([string[]]$Arguments) {
    'claude ' + (($Arguments | ForEach-Object { if ($_ -match '\s') { "'$_'" } else { $_ } }) -join ' ')
}

if ($DryRun) {
    $issues = Get-OpenIssues
    $plan = @(Invoke-QueueUpkeep $issues -Plan)
    if ($plan.Count) { $plan } else { 'Nothing to unblock or convert.' }
    $busy = Test-ProjectBusy
    if ($busy) { "Project busy: $($busy.Reason)." } else { 'Project free.' }
    $stall = Get-QueueStall $issues $SkipLabels
    if ($stall) { "Queue stalled ($($stall.Reason)):"; $stall.Detail } else { 'The queue is not stalled.' }
    $target = if ($StoryNumber) { gh issue view $StoryNumber --repo $GhRepo --json number,title,labels | ConvertFrom-Json } else { Get-NextStory -Issues $issues }
    if (-not $target) { 'No workable story.'; exit 0 }
    $model = Get-StoryModel $target
    "#$($target.number) $($target.title) [labels: $((Get-LabelNames $target) -join ', ')] -> $model"
    Format-CommandLine (Get-ClaudeArgs $target.number $model $AllowedTools)
    exit 0
}

function Stop-Tree([int]$Id) {
    foreach ($c in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$Id")) { Stop-Tree $c.ProcessId }
    Stop-Process -Id $Id -Force -ErrorAction SilentlyContinue
}

function Get-SessionActivity([int]$N, [datetime]$Since) {
    # The newest sign of life since the session started: a progress comment on the issue, a commit or branch change
    # (.git/HEAD and index), or a file written under the checkout's source folders.
    $times = @()
    $c = gh api "repos/$GhRepo/issues/$N/comments?since=$($Since.ToUniversalTime().ToString('s'))Z&per_page=100" --jq '.[-1].created_at' 2>$null
    if ($c) { try { $times += ([datetime]$c).ToLocalTime() } catch { } }
    foreach ($f in @((Join-Path $Repo '.git\HEAD'), (Join-Path $Repo '.git\index'))) {
        if (Test-Path $f) { $times += (Get-Item $f).LastWriteTime }
    }
    foreach ($d in 'scripts', 'packs', 'templates', 'styles', 'lang', 'tools', 'dev', 'docs') {
        $dir = Join-Path $Repo $d
        if (-not (Test-Path $dir)) { continue }
        $newest = Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($newest) { $times += $newest.LastWriteTime }
    }
    Get-LatestTime $times
}

function Stop-StoppedSession([int]$N, [string]$Reason) {
    # After the watchdog stopped a session: WIP-commit and push its branch, go back to main with a clean tree,
    # tell the story, name the branch in its body, and (the caller) escalate it like a failed Sonnet session.
    $branch = git -C $Repo rev-parse --abbrev-ref HEAD
    $pushed = $false
    if ($branch -like "feature/$N-*") {
        if (git -C $Repo status --porcelain) {
            git -C $Repo add -A 2>&1 | Out-Null
            git -C $Repo commit --quiet -m "WIP #${N}: session stopped by the watchdog" 2>&1 | Out-Null
        }
        git -C $Repo push --quiet -u origin $branch 2>&1 | Out-Null
        $pushed = ($LASTEXITCODE -eq 0)
        if (-not $pushed) { Note "Watchdog: pushing $branch for #$N failed." }
    }
    if ($branch -ne 'main' -and -not (git -C $Repo status --porcelain --untracked-files=no)) {
        git -C $Repo checkout main --quiet 2>$null
        git -C $Repo pull --ff-only --quiet 2>$null
    }
    $where = if ($branch -like "feature/$N-*") { "branch ``$branch`` ($(if ($pushed) { 'pushed' } else { 'not pushed' }))" } else { "no story branch (the checkout was on $branch)" }
    gh issue comment $N --repo $GhRepo --body "**Runner:** the watchdog stopped this story's session: $Reason. Work so far: $where. The runner escalates it as for a failed Sonnet session and carries on with the queue." 2>&1 | Out-Null
    if ($branch -like "feature/$N-*") {
        $body = (gh issue view $N --repo $GhRepo --json body --jq .body) -join "`n"
        Set-IssueBody $N (Add-ResumeNote $body $branch)
    }
    Note "Watchdog stopped #${N}: $Reason. $where."
}

function Invoke-ClaudeSession([int]$N, [string]$Model, [string]$LogPath) {
    "--- #$N on $Model $(Get-Date -Format s) ---" | Out-File -FilePath $LogPath -Encoding utf8 -Append
    $claudeArgs = Get-ClaudeArgs $N $Model $AllowedTools
    $quoted = $claudeArgs | ForEach-Object { if ($_ -match '[\s()]') { '"' + $_ + '"' } else { $_ } }
    $outFile = Join-Path $LogDir "session-$N.out"; $errFile = Join-Path $LogDir "session-$N.err"
    $started = Get-Date
    $proc = Start-Process -FilePath (Get-Command claude).Source -ArgumentList $quoted -NoNewWindow -PassThru `
        -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    # Reading Handle opens the process handle while it runs; without it Windows PowerShell 5.1 loses the exit code.
    $procHandle = $proc.Handle
    $last = $started; $stopReason = $null
    while (-not $proc.WaitForExit(60000)) {
        $seen = Get-SessionActivity $N $started
        if ($seen -and $seen -gt $last) { $last = $seen }
        $d = Get-WatchdogDecision $started (Get-Date) $last $false
        if ($d.Action -eq 'Stop') { $stopReason = $d.Reason; Stop-Tree $proc.Id; break }
    }
    if (-not $stopReason) { $proc.WaitForExit() }
    $code = if ($stopReason) { 1 } elseif ($null -eq $proc.ExitCode) { 'unknown' } else { $proc.ExitCode }
    $out = @(Get-Content $outFile -ErrorAction SilentlyContinue) + @(Get-Content $errFile -ErrorAction SilentlyContinue)
    $out | Out-File -FilePath $LogPath -Encoding utf8 -Append
    Remove-Item $outFile, $errFile -ErrorAction SilentlyContinue
    if ($stopReason) {
        "=== #$N stopped by the watchdog: $stopReason ===" | Out-File -FilePath $LogPath -Encoding utf8 -Append
        Stop-StoppedSession $N $stopReason
        return @{ Result = $WatchdogResult; Code = $code }
    }
    $result = ([regex]::Match(($out | Out-String), 'RUNNER_(CLOSED|BLOCKED)')).Value
    if (-not $result) { $result = 'NO RESULT LINE' }
    @{ Result = $result; Code = $code }
}

function Request-Escalation([int]$N, [string]$Reason, [string]$LogPath) {
    # Adds opus and reruns, unless the session left the tree unfit for another session (uncommitted changes).
    if (git -C $Repo status --porcelain --untracked-files=no) {
        Note "Story #$N would escalate to Opus ($Reason), but the working tree has uncommitted changes; not rerun."
        return $false
    }
    if ((git -C $Repo rev-parse --abbrev-ref HEAD) -ne 'main') { git -C $Repo checkout main --quiet 2>$null }
    gh issue edit $N --repo $GhRepo --add-label $OpusLabel 2>&1 | Out-Null
    gh issue edit $N --repo $GhRepo --remove-label 'needs-human,blocked' 2>&1 | Out-Null
    gh issue comment $N --repo $GhRepo --body "**Runner:** escalated to Opus: $Reason. The runner added the opus label and runs the story again on Opus now." 2>&1 | Out-Null
    Note "Story #$N escalated to Opus: $Reason."
    "=== #$N escalated to Opus: $Reason ===" | Out-File -FilePath $LogPath -Encoding utf8 -Append
    return $true
}

if (-not $Work) {
    $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" |
        Where-Object { $_.CommandLine -like '*no-runner.ps1*-Work*' }
    if ($running) { exit 0 }   # a run is in progress

    $paused = Test-Paused
    if ($paused) { Note "Skipped: $paused."; exit 0 }   # a pause is deliberate, so it is not a stall
    $busy = Test-ProjectBusy
    if ($busy) { Update-Stall $busy; Note "Skipped: $($busy.Reason)."; exit 0 }

    # Pull script and instruction updates. If anything changed, restart with the new version of this file.
    $before = git -C $Repo rev-parse HEAD
    git -C $Repo pull --ff-only --quiet 2>$null
    if ((git -C $Repo rev-parse HEAD) -ne $before) { & $Self; exit 0 }

    $issues = Invoke-QueueUpkeep (Get-OpenIssues)
    $stalled = Get-QueueStall $issues $SkipLabels
    Update-Stall $stalled
    if ($stalled) { Note "Skipped: $($stalled.Reason)."; exit 0 }
    if (-not (Get-NextStory -Issues $issues)) { exit 0 }
    Start-Process powershell.exe -WindowStyle Hidden -WorkingDirectory $Repo -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$Self`"", '-Work')
    exit 0
}

$Host.UI.RawUI.WindowTitle = 'Neon Odyssey runner'
Set-Location $Repo
$Log = Join-Path $LogDir ("run-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
"=== Neon Odyssey run started $(Get-Date -Format s) ===" | Out-File -FilePath $Log -Encoding utf8

function Get-RunnerHash {
    (Get-ChildItem (Join-Path $Repo 'tools\runner') -Filter *.ps1 | Sort-Object Name |
        ForEach-Object { (Get-FileHash $_.FullName -Algorithm SHA256).Hash }) -join ''
}
$StartHash = Get-RunnerHash
$restart = $false

$tried = @()
for ($i = 1; $i -le $MaxStories; $i++) {
    # A pause takes effect between stories: the story in progress is finished first.
    $paused = Test-Paused
    if ($paused) { "Stopping: $paused." | Out-File -FilePath $Log -Encoding utf8 -Append; break }
    $busy = Test-ProjectBusy
    if ($busy) { "Stopping: $($busy.Reason)." | Out-File -FilePath $Log -Encoding utf8 -Append; break }

    $story = Get-NextStory -Exclude $tried -Issues (Invoke-QueueUpkeep (Get-OpenIssues))
    if (-not $story) { 'No workable stories left.' | Out-File -FilePath $Log -Encoding utf8 -Append; break }
    $n = $story.number
    $tried += $n   # never retry the same story within one run

    "=== Story #$n $($story.title) - $(Get-Date -Format s) ===" | Out-File -FilePath $Log -Encoding utf8 -Append
    $outcome = Invoke-StoryRun $story `
        { param($model) Invoke-ClaudeSession $n $model $Log } `
        { gh issue view $n --repo $GhRepo --json state,labels | ConvertFrom-Json } `
        { param($reason) Request-Escalation $n $reason $Log }
    $result = $outcome.Result
    $code = $outcome.Code
    "=== #$n finished on $($outcome.Model): $result (exit $code) $(Get-Date -Format s) ===" | Out-File -FilePath $Log -Encoding utf8 -Append
    Note "Story #$n ran on $($outcome.Model)$(if ($outcome.Escalated) { ' (escalated from Sonnet)' }): $result (exit $code)."

    $leftovers = git -C $Repo status --porcelain --untracked-files=no
    if ($result -eq 'NO RESULT LINE') { Note "Story #$n ended with no result line (exit $code); see $(Split-Path $Log -Leaf)." }
    if ($leftovers) { Note "Story #$n left uncommitted changes: $(($leftovers | ForEach-Object { $_.Trim() }) -join '; ')." }
    if ($code -ne 'unknown' -and $code -ne 0 -and $result -ne $WatchdogResult) { 'Claude exited with an error; stopping.' | Out-File -FilePath $Log -Encoding utf8 -Append; break }

    # Put a session left on a branch back on main so the next story starts clean.
    if ((git -C $Repo rev-parse --abbrev-ref HEAD) -ne 'main' -and -not (git -C $Repo status --porcelain --untracked-files=no)) {
        git -C $Repo checkout main --quiet 2>$null
    }

    # A story that changed the runner's own scripts takes effect from the next story.
    if ((Get-RunnerHash) -ne $StartHash) {
        "Runner scripts changed; restarting with the new version." | Out-File -FilePath $Log -Encoding utf8 -Append
        Note "Runner scripts changed during #$n; restarting the run with the new version."
        $restart = $true
        break
    }
}

"=== Neon Odyssey run ended $(Get-Date -Format s) ===" | Out-File -FilePath $Log -Encoding utf8 -Append
if ($restart) {
    Start-Process powershell.exe -WindowStyle Hidden -WorkingDirectory $Repo -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$Self`"", '-Work')
}
exit 0

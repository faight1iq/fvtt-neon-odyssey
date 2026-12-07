# The runner's own queue upkeep (CLAUDE.md, Waiting and blocking). Dot-sourced by no-runner.ps1
#, after story-order.ps1. Pure functions: they take the issues as gh returns them and call
# nothing; no-runner.ps1 applies what they return.
#
# - Waiting is not blocking: a story that can't start only because other issues are open carries **After:** #a, #b.
# - A blocked story names why on a machine-readable body line, and the runner clears it when the reason is gone:
#     **Blocked by:** #a, #b   every listed issue (and every open split-off of one) is closed
#     **Blocked on:** foundry   the project is free again (also: foundry, dirty, branch, project)
#   A blocked story with neither line, or labeled needs-human, waits for John and is left alone.
# - Order written as prose ("runs after #12", "waits on #12") becomes an After line; prose order that names no
#   issue number is reported, never guessed.
# - When open stories exist but none can run, the queue is stalled (no-runner.ps1 opens a runner-stalled issue
#   after 30 minutes, as for the Foundry and dirty-tree stalls).

$BlockChecks = @('foundry', 'dirty', 'branch', 'project')

# Sentences that put a story in order in words.
$ProseOrderPattern = '(?i)\b(?:(?:runs?|starts?|comes?|goes|picked\s+up|worked|done)\s+after|after\s+(?=#\d)|waits?\s+(?:on|for)|waiting\s+(?:on|for)|blocked\s+on\s+order|depends\s+on|needs\s+(?=#\d))'

function Get-Labels($Issue) { @($Issue.labels | ForEach-Object { if ($_ -is [string]) { $_ } else { $_.name } }) }

function Format-IssueList([int[]]$Numbers) {
    # "#1", "#1 and #2", "#1, #2 and #3".
    $refs = @($Numbers | ForEach-Object { "#$_" })
    if ($refs.Count -le 1) { return ($refs -join '') }
    (($refs[0..($refs.Count - 2)]) -join ', ') + ' and ' + $refs[-1]
}

function Get-BlockReason($Issue) {
    # The machine-readable reason a blocked story gives on its body, or $null (it waits for John).
    $by = @(Get-IssueRefs $Issue.body 'Blocked by')
    if ($by.Count) { return [pscustomobject]@{ Kind = 'issues'; Numbers = $by; Check = $null } }
    $m = [regex]::Match("$($Issue.body)", '\*\*Blocked on:\*\*\s*`?([A-Za-z]+)')
    if ($m.Success -and $BlockChecks -contains $m.Groups[1].Value.ToLower()) {
        return [pscustomobject]@{ Kind = 'project'; Numbers = @(); Check = $m.Groups[1].Value.ToLower() }
    }
    $null
}

function Remove-BlockLine([string]$Body) {
    # The body without its Blocked by / Blocked on line, so a later block for John isn't cleared by a stale one.
    # A marker sharing its line with other text loses only itself, up to the next bold marker.
    $Body = $Body -replace '(?m)^[^\r\n*]*\*\*Blocked (by|on):\*\*[^\r\n*]*(\r?\n|$)', ''
    ($Body -replace ('\*\*Blocked (by|on):\*\*' + $MarkerTextPattern), '').TrimEnd() + "`n"
}

function Get-Unblocks($Issues, [string]$BusyKey) {
    # The blocked stories whose reason is gone: Number, Message (the comment), Body (without the block line).
    # $BusyKey: Test-ProjectBusy's Key, or empty when the project is free. needs-human is never cleared.
    $open = @($Issues | ForEach-Object { [int]$_.number })
    $splitOffs = Get-OpenSplitOffs $Issues
    foreach ($i in $Issues) {
        $labels = Get-Labels $i
        if (-not ($labels -contains 'story' -and $labels -contains 'blocked') -or $labels -contains 'needs-human') { continue }
        $reason = Get-BlockReason $i
        if (-not $reason) { continue }
        $msg = $null
        if ($reason.Kind -eq 'issues') {
            $waiting = @($reason.Numbers | Where-Object { Test-StillOpen $_ $open $splitOffs ([int]$i.number) })
            if ($waiting.Count -eq 0) {
                $verb = if ($reason.Numbers.Count -eq 1) { 'is' } else { 'are' }
                $msg = "**Runner:** unblocked, $(Format-IssueList $reason.Numbers) $verb closed."
            }
        } else {
            $free = (-not $BusyKey) -or ($reason.Check -ne 'project' -and -not $BusyKey.StartsWith($reason.Check))
            if ($free) { $msg = "**Runner:** unblocked, the project check ($($reason.Check)) is free again." }
        }
        if ($msg) { [pscustomobject]@{ Number = [int]$i.number; Message = $msg; Body = (Remove-BlockLine $i.body) } }
    }
}

function Remove-ContextSections([string]$Text) {
    # The text without its "What is wrong" and "Also" sections (a heading to the next heading): they describe other
    # stories' order, not this one's.
    $keep = $true
    $out = foreach ($line in ($Text -split '\r?\n')) {
        if ($line -match '^\s*#{1,6}\s') { $keep = $line -notmatch '^\s*#{1,6}\s*(What is wrong|Also)\b' }
        if ($keep) { $line }
    }
    $out -join "`n"
}

function Test-RunsFirst($Issue) {
    # A runner-repair story: labeled next and P0 or P1, its body saying it must run first. Prose order never holds it.
    $l = Get-Labels $Issue
    ($l -contains 'next') -and (($l -contains 'P0') -or ($l -contains 'P1')) -and ("$($Issue.body)" -match '(?i)\bmust\s+run\s+first\b')
}

function Get-ProseOrder([string]$Body, [int]$Self = 0) {
    # Issue numbers named by sentences that order the story in words (not on an After, Split from or Blocked line),
    # and the order sentences that name none. The story's own number and its feature (Part of #n) are left out:
    # waiting on the feature would wait forever.
    $numbers = New-Object System.Collections.Generic.List[int]
    $unresolved = @()
    if (-not $Body) { return [pscustomobject]@{ Numbers = @(); Unresolved = @() } }
    $feature = @([regex]::Matches($Body, 'Part of #(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
    $text = [regex]::Replace($Body, '\*\*(After|Split from|Blocked by|Blocked on):\*\*' + $MarkerTextPattern, '')
    foreach ($sentence in ((Remove-ContextSections $text) -split '(?<=[.!?;])\s+|\n')) {
        if ($sentence -notmatch $ProseOrderPattern) { continue }
        $found = @()
        foreach ($r in [regex]::Matches($sentence, '#(\d+)(?:\s*(?:\p{Pd}|to)\s*#?(\d+))?')) {
            $a = [int]$r.Groups[1].Value
            $b = if ($r.Groups[2].Success) { [int]$r.Groups[2].Value } else { $a }
            if ($b -lt $a -or $b - $a -gt 20) { $b = $a }
            $found += $a..$b
        }
        $found = @($found | Where-Object { $_ -ne $Self -and $feature -notcontains $_ })
        if ($found.Count) { foreach ($n in $found) { if (-not $numbers.Contains($n)) { $numbers.Add($n) } } }
        else { $unresolved += $sentence.Trim() }
    }
    [pscustomobject]@{ Numbers = @($numbers); Unresolved = $unresolved }
}

function Add-AfterLine([string]$Body, [int[]]$Numbers) {
    # The body with an After line naming $Numbers (merged into an existing After line, or put after Part of).
    $line = '**After:** ' + (($Numbers | ForEach-Object { "#$_" }) -join ', ')
    $existing = @(Get-IssueRefs $Body 'After')
    if ($existing.Count) {
        $all = @($existing) + @($Numbers | Where-Object { $existing -notcontains $_ })
        return [regex]::Replace($Body, '\*\*After:\*\*(?:(?!\*\*)[^\r\n])*?(?=[ \t]*(?:\*\*|\r|\n|$))', ('**After:** ' + (($all | ForEach-Object { "#$_" }) -join ', ')), 1)
    }
    $m = [regex]::Match($Body, '^Part of #\d+\.?[^\r\n]*\r?\n')
    if ($m.Success) { return $Body.Substring(0, $m.Length) + "`n$line`n" + $Body.Substring($m.Length) }
    "$line`n`n$Body"
}

function Get-OrderFixes($Issues) {
    # Open stories with order in words and no After line: Number and Body (with the After line) when the words name
    # issues, or Unresolved (the sentences) when they name none.
    foreach ($i in $Issues) {
        if ((Get-Labels $i) -notcontains 'story' -or @(Get-IssueRefs $i.body 'After').Count -or (Test-RunsFirst $i)) { continue }
        $prose = Get-ProseOrder $i.body ([int]$i.number)
        if ($prose.Numbers.Count) {
            [pscustomobject]@{ Number = [int]$i.number; Numbers = $prose.Numbers; Body = (Add-AfterLine $i.body $prose.Numbers); Unresolved = @() }
        } elseif ($prose.Unresolved.Count) {
            [pscustomobject]@{ Number = [int]$i.number; Numbers = @(); Body = $null; Unresolved = $prose.Unresolved }
        }
    }
}

function Get-QueueStall($Issues, [string[]]$SkipLabels) {
    # $null when a story can run or no story is open that the runner could ever run (all needs-human, spike or
    # deferred). Otherwise a stall like Test-ProjectBusy's (Key 'queue'), naming each story and what it waits for.
    $never = @('needs-human', 'spike', 'deferred')
    $candidates = @($Issues | Where-Object { $l = Get-Labels $_; ($l -contains 'story') -and -not ($l | Where-Object { $never -contains $_ }) })
    if ($candidates.Count -eq 0) { return $null }
    if (Select-NextStory $Issues $SkipLabels) { return $null }
    $open = @($Issues | ForEach-Object { [int]$_.number })
    $splitOffs = Get-OpenSplitOffs $Issues
    $rows = foreach ($s in ($candidates | Sort-Object { [int]$_.number })) {
        $why = @()
        if ((Get-Labels $s) -contains 'blocked') {
            $r = Get-BlockReason $s
            if (-not $r) { $why += 'blocked, no machine-readable reason (needs John: see its last comment)' }
            elseif ($r.Kind -eq 'issues') { $why += "blocked by $(Format-IssueList $r.Numbers)" }
            else { $why += "blocked on $($r.Check)" }
        }
        $waiting = @(Get-WaitingOn $s $open $splitOffs)
        if ($waiting.Count) { $why += "waits on $(Format-IssueList $waiting) (After)" }
        if (-not $why.Count) { $why += 'held by a skip label' }
        "- #$($s.number) $($s.title): $($why -join '; ')"
    }
    [pscustomobject]@{ Key = 'queue'; Reason = 'every open story is blocked or waiting';
        Detail = ($rows -join "`n");
        Fix = 'Answer the blocked stories (their last comments say what is needed) and remove `blocked`, or add a **Blocked by:** line naming the issues they wait on. This issue closes on the first check after a story can run.' }
}

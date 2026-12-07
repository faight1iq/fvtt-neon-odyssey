# The runner's story order (CLAUDE.md, Story order). Dot-sourced by no-runner.ps1.
# Pure functions: they take the issues as gh returns them and call nothing.
#
# A story whose body has an After line (**After:** #12, or several: #12, #13) isn't picked until every
# issue it lists is closed and every open story split off from those issues is closed. A split-off carries
# **Split from:** #X (and X's own Split from numbers, so a split of a split still counts).
# A deferred split-off blocks nothing.
# A story never waits on itself, nor on an issue only because it is that issue's split-off.

# A marker's numbers end at the next bold marker or the end of the line, whichever is first: a body written
# on one line ("**Split from:** #5, #6  ...  **After:** #7") never lends one marker's numbers to another.
$MarkerTextPattern = '((?:(?!\*\*)[^\r\n])*)'

function Get-IssueRefs([string]$Body, [string]$Field) {
    # The issue numbers after the body's **<Field>:** marker, or none.
    if (-not $Body) { return @() }
    $m = [regex]::Match($Body, '\*\*' + [regex]::Escape($Field) + ':\*\*' + $MarkerTextPattern)
    if (-not $m.Success) { return @() }
    return @([regex]::Matches($m.Groups[1].Value, '#(\d+)') | ForEach-Object { [int]$_.Groups[1].Value } | Select-Object -Unique)
}

function Test-StillOpen([int]$Number, $OpenNumbers, $OpenSplitOffs, [int]$Self = 0) {
    # True when #Number is open, or an open split-off other than the asking story still comes from it.
    # A story is never held by itself: its own number and its own Split from line don't count.
    if ($Number -eq $Self) { return $false }
    if ($OpenNumbers -contains $Number) { return $true }
    $OpenSplitOffs.ContainsKey($Number) -and @($OpenSplitOffs[$Number] | Where-Object { $_ -ne $Self }).Count -gt 0
}

function Get-WaitingOn($Story, $OpenNumbers, $OpenSplitOffs) {
    # The After issues this story still waits on: open themselves, or with an open split-off.
    $self = [int]$Story.number
    @(Get-IssueRefs $Story.body 'After' | Where-Object { Test-StillOpen $_ $OpenNumbers $OpenSplitOffs $self })
}

function Get-OpenSplitOffs($Issues) {
    # Every issue an open, not deferred story was split off from: parent number -> the open split-offs' numbers.
    $splitOffs = @{}
    foreach ($i in $Issues) {
        if (@($i.labels.name) -contains 'deferred') { continue }
        foreach ($x in (Get-IssueRefs $i.body 'Split from')) {
            if ($x -eq [int]$i.number) { continue }
            if (-not $splitOffs.ContainsKey($x)) { $splitOffs[$x] = @() }
            $splitOffs[$x] += [int]$i.number
        }
    }
    $splitOffs
}

function Select-NextStory($Issues, [string[]]$SkipLabels, [int[]]$Exclude = @()) {
    # $Issues: every open issue (number, title, labels, body). Returns the story to work next, or $null.
    # Order: Playthrough stories first, then P0..P3 (unlabeled last), 'next' first within a priority,
    # then the lowest number; among the stories no skip label holds and no After line holds back.
    $open = @($Issues | ForEach-Object { [int]$_.number })
    $splitOffs = Get-OpenSplitOffs $Issues
    $ready = $Issues | Where-Object {
        $names = @($_.labels.name)
        ($names -contains 'story') -and -not ($names | Where-Object { $SkipLabels -contains $_ }) -and
            ($Exclude -notcontains $_.number) -and (@(Get-WaitingOn $_ $open $splitOffs).Count -eq 0)
    }
    $ready | Sort-Object `
        @{ Expression = { if ($_.title -like 'Playthrough *') { 0 } else { 1 } } },
        @{ Expression = { $p = @($_.labels.name) | Where-Object { $_ -match '^P[0-3]$' } | Select-Object -First 1
                          if ($p) { [int]$p.Substring(1) } else { 4 } } },
        @{ Expression = { if (@($_.labels.name) -contains 'next') { 0 } else { 1 } } },
        @{ Expression = { [int]$_.number } } |
        Select-Object -First 1
}

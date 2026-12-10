$ErrorActionPreference = 'Stop'

$backupScript = Join-Path $PSScriptRoot 'backup-prod.ps1'
$temporaryDirectory = Join-Path $env:TEMP "lits-backup-validation-$([guid]::NewGuid().ToString('N'))"
$powershellPath = (Get-Process -Id $PID).Path
$checks = 0

New-Item -ItemType Directory -Path $temporaryDirectory -ErrorAction Stop | Out-Null

function Invoke-SyntheticDumpCheck([string]$Name, [string]$Dump, [bool]$ShouldPass) {
    $dumpPath = Join-Path $temporaryDirectory "$Name.sql"
    $stdoutPath = Join-Path $temporaryDirectory "$Name.stdout.log"
    $stderrPath = Join-Path $temporaryDirectory "$Name.stderr.log"
    Set-Content -LiteralPath $dumpPath -Value $Dump -Encoding UTF8
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -ValidateDumpPath "{1}"' -f $backupScript, $dumpPath
    $process = Start-Process -FilePath $powershellPath -ArgumentList $arguments -Wait -PassThru -NoNewWindow `
        -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
    $exitCode = $process.ExitCode

    if ($ShouldPass -and $exitCode -ne 0) {
        throw "$Name should have passed but failed: $(Get-Content -Raw $stderrPath)"
    }

    if (!$ShouldPass -and $exitCode -eq 0) {
        throw "$Name should have failed closed but passed."
    }

    $script:checks += 1
    Write-Host "PASS: $Name"
}

function Invoke-SyntheticBackupVerification([string]$Name, [bool]$ShouldPass) {
    $backupPath = Join-Path $temporaryDirectory $Name
    New-Item -ItemType Directory -Path $backupPath -ErrorAction Stop | Out-Null
    $dumpPath = Join-Path $backupPath 'application-data.sql'
    $manifestPath = Join-Path $backupPath 'backup-manifest.json'
    $fullDump = (($base | Where-Object { $_ -notlike '-- PostgreSQL database dump complete' }) + $recurrence + '-- PostgreSQL database dump complete') -join "`n"
    Set-Content -LiteralPath $dumpPath -Value $fullDump -Encoding UTF8
    $hash = (Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest = [ordered]@{
        manifestVersion = 1
        status = 'complete_validated'
        schemaCoverage = @{
            mode = 'recurrence-enabled'
            tables = @(
                'public.projects', 'public.tasks', 'project_hierarchy_private.account_guards',
                'public.recurring_series', 'public.recurring_rule_versions', 'recurrence_private.action_receipts',
                'recurrence_private.completion_restart_origins', 'recurrence_private.generation_progress',
                'recurrence_private.reconciliation_budgets', 'recurrence_private.reconciliation_turns'
            )
        }
        databaseDump = @{ file = 'application-data.sql'; bytes = (Get-Item $dumpPath).Length; sha256 = $hash; postgresCompletionMarker = $true }
    }
    $manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

    if ($Name -eq 'checksum-mismatch') {
        Add-Content -LiteralPath $dumpPath -Value '-- synthetic post-export change' -Encoding UTF8
    }
    elseif ($Name -eq 'failed-partial-backup') {
        $manifest.status = 'failed_or_partial'
        $manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
    }

    $stdoutPath = Join-Path $temporaryDirectory "$Name.verify.stdout.log"
    $stderrPath = Join-Path $temporaryDirectory "$Name.verify.stderr.log"
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -VerifyBackupDirectory "{1}"' -f $backupScript, $backupPath
    $process = Start-Process -FilePath $powershellPath -ArgumentList $arguments -Wait -PassThru -NoNewWindow `
        -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
    if ($ShouldPass -and $process.ExitCode -ne 0) {
        throw "$Name should verify but failed: $(Get-Content -Raw $stderrPath)"
    }
    if (!$ShouldPass -and $process.ExitCode -eq 0) {
        throw "$Name should fail verification but passed."
    }

    $script:checks += 1
    Write-Host "PASS: $Name"
}

try {
    $base = @(
        'COPY public.projects (id) FROM stdin;',
        '\.',
        'COPY public.tasks (id) FROM stdin;',
        '\.',
        'COPY project_hierarchy_private.account_guards (user_id) FROM stdin;',
        '\.',
        '-- PostgreSQL database dump complete'
    )
    $recurrence = @(
        'COPY public.recurring_series (id) FROM stdin;', '\.',
        'COPY public.recurring_rule_versions (id) FROM stdin;', '\.',
        'COPY recurrence_private.action_receipts (request_id) FROM stdin;', '\.',
        'COPY recurrence_private.completion_restart_origins (task_id) FROM stdin;', '\.',
        'COPY recurrence_private.generation_progress (rule_id) FROM stdin;', '\.',
        'COPY recurrence_private.reconciliation_budgets (transaction_id) FROM stdin;', '\.',
        'COPY recurrence_private.reconciliation_turns (series_id) FROM stdin;', '\.'
    )

    Invoke-SyntheticDumpCheck 'empty-pre-recurrence-tables' ($base -join "`n") $true
    Invoke-SyntheticDumpCheck 'empty-recurrence-tables' (($base + $recurrence) -join "`n") $true
    Invoke-SyntheticDumpCheck 'partial-recurrence-schema' (($base + $recurrence[0..5]) -join "`n") $false
    Invoke-SyntheticDumpCheck 'missing-required-table' (($base | Where-Object { $_ -notlike 'COPY public.tasks*' }) -join "`n") $false
    Invoke-SyntheticDumpCheck 'unexpected-application-table' (($base + 'COPY public.unreviewed_table (id) FROM stdin;') -join "`n") $false
    Invoke-SyntheticDumpCheck 'missing-completion-marker' (($base | Where-Object { $_ -notlike '-- PostgreSQL database dump complete' }) -join "`n") $false
    Invoke-SyntheticBackupVerification 'valid-backup-manifest' $true
    Invoke-SyntheticBackupVerification 'checksum-mismatch' $false
    Invoke-SyntheticBackupVerification 'failed-partial-backup' $false

    $fakeRoot = Join-Path $temporaryDirectory 'invalid-target-checkout'
    $fakeScripts = Join-Path $fakeRoot 'scripts'
    $fakeLinkDirectory = Join-Path $fakeRoot 'supabase\.temp'
    $fakeBin = Join-Path $temporaryDirectory 'fake-bin'
    New-Item -ItemType Directory -Path $fakeScripts, $fakeLinkDirectory, $fakeBin -Force | Out-Null
    Copy-Item -LiteralPath $backupScript -Destination (Join-Path $fakeScripts 'backup-prod.ps1')
    Set-Content -LiteralPath (Join-Path $fakeLinkDirectory 'project-ref') -Value 'bbbbbbbbbbbbbbbbbbbb' -Encoding ASCII
    $cliMarker = Join-Path $temporaryDirectory 'pnpm-was-called.txt'
    Set-Content -LiteralPath (Join-Path $fakeBin 'pnpm.cmd') -Value "@echo called>$cliMarker" -Encoding ASCII
    $oldPath = $env:PATH
    try {
        $env:PATH = "$fakeBin;$oldPath"
        $stdoutPath = Join-Path $temporaryDirectory 'invalid-target.stdout.log'
        $stderrPath = Join-Path $temporaryDirectory 'invalid-target.stderr.log'
        $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -ExpectedProjectRef aaaaaaaaaaaaaaaaaaaa -BackupRoot "{1}"' -f `
            (Join-Path $fakeScripts 'backup-prod.ps1'), (Join-Path $temporaryDirectory 'rejected-backups')
        $process = Start-Process -FilePath $powershellPath -ArgumentList $arguments -Wait -PassThru -NoNewWindow `
            -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
        if ($process.ExitCode -eq 0 -or (Test-Path -LiteralPath $cliMarker)) {
            throw 'A mismatched target must stop before invoking pnpm or creating a backup.'
        }
    }
    finally {
        $env:PATH = $oldPath
    }
    $checks += 1
    Write-Host 'PASS: mismatched linked target stops before CLI invocation'

    Write-Host "Synthetic backup coverage checks passed: $checks"
}
finally {
    if (Test-Path -LiteralPath $temporaryDirectory) {
        Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force
    }
}

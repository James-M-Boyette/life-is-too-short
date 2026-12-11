$ErrorActionPreference = 'Stop'

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$temporaryRoot = Join-Path $env:TEMP "lits-backup-validation-$([guid]::NewGuid().ToString('N'))"
$testRepository = Join-Path $temporaryRoot 'repository'
$testScripts = Join-Path $testRepository 'scripts'
$testMigrations = Join-Path $testRepository 'supabase\migrations'
$testLinkDirectory = Join-Path $testRepository 'supabase\.temp'
$syntheticOutputRoot = Join-Path $temporaryRoot 'backups'
$expectedRef = 'aaaaaaaaaaaaaaaaaaaa'
$expectedRootMarker = 'synthetic-backup-root-' + [guid]::NewGuid().ToString('N')
$checks = 0

function Assert-That([bool]$Condition, [string]$Message) {
    if (!$Condition) {
        throw $Message
    }
}

function Assert-ManifestTamperingRejected([string]$Name, [string]$ManifestPath, [string]$DumpPath, [scriptblock]$Mutate) {
    $original = [System.IO.File]::ReadAllText($ManifestPath)
    $manifest = $original | ConvertFrom-Json
    & $Mutate $manifest
    [System.IO.File]::WriteAllText($ManifestPath, ($manifest | ConvertTo-Json -Depth 16), [System.Text.UTF8Encoding]::new($false))
    $rejected = $false
    try {
        [void](Assert-Manifest $ManifestPath $DumpPath $expectedRef 'recurrence-installed')
    }
    catch {
        $rejected = $true
    }
    finally {
        [System.IO.File]::WriteAllText($ManifestPath, $original, [System.Text.UTF8Encoding]::new($false))
    }
    Assert-That $rejected "$Name was accepted by manifest verification."
    $script:checks += 1
    Write-Host "PASS: manifest verification rejects $Name"
}

function Complete-TestDump([string]$Mode, [string]$Data = '') {
    $tables = @(
        'public.projects', 'public.tasks', 'project_hierarchy_private.account_guards'
    )
    if ($Mode -ceq 'recurrence-installed') {
        $tables += @(
            'public.recurring_series', 'public.recurring_rule_versions',
            'recurrence_private.action_receipts', 'recurrence_private.completion_restart_origins',
            'recurrence_private.generation_progress', 'recurrence_private.reconciliation_budgets',
            'recurrence_private.reconciliation_turns'
        )
    }

    $lines = @(
        '-- PostgreSQL database dump',
        '-- Dumped by pg_dump version 17.11',
        'SET statement_timeout = 0;',
        "SELECT pg_catalog.set_config('search_path', '', false);",
        '\restrict synthetic-token'
    )
    foreach ($table in $tables) {
        $lines += "COPY $table (id) FROM stdin;"
        if ($Data -and $table -ceq 'public.tasks') {
            $lines += $Data
        }
        $lines += '\.'
    }
    $lines += '-- PostgreSQL database dump complete'
    $lines += '\unrestrict synthetic-token'
    return $lines -join "`n"
}

function Invoke-ExpectedDumpCheck([string]$Name, [string]$Mode, [string]$Dump, [bool]$ShouldPass) {
    $path = Join-Path $temporaryRoot "$Name.sql"
    [System.IO.File]::WriteAllText($path, $Dump, [System.Text.UTF8Encoding]::new($false))
    $succeeded = $true
    try {
        $null = Get-DataDumpCoverage $path $Mode
    }
    catch {
        $succeeded = $false
    }
    Assert-That ($succeeded -eq $ShouldPass) "$Name expected pass=$ShouldPass, actual pass=$succeeded."
    $script:checks += 1
    Write-Host "PASS: $Name"
}

function New-MigrationListOutput([string]$Mode) {
    $migrationManifest = Get-ApprovedMigrationManifest
    $localNames = @($migrationManifest.approved | ForEach-Object { $_.name }) + @($migrationManifest.excluded | ForEach-Object { $_.name })
    $installedNames = if ($Mode -ceq 'pre-recurrence') { @($migrationManifest.pre) } else { @($migrationManifest.pre + $migrationManifest.recurrence) }
    $installedIds = @($installedNames | ForEach-Object { $_.Substring(0, 14) })
    $lines = @(
        'LOCAL           |     REMOTE      | TIME (UTC)',
        '----------------|-----------------|----------------------'
    )
    foreach ($name in $localNames) {
        $id = $name.Substring(0, 14)
        if ($id -in $installedIds) {
            $lines += " $id | $id | 2026-12-10 12:00:00"
        }
        else {
            $lines += " $id |                | 2026-12-10 12:00:00"
        }
    }
    return $lines -join "`n"
}

function Reset-FakeCli([string]$Mode = 'recurrence-installed') {
    $script:fakeMode = $Mode
    $script:fakeDumpBehavior = 'success'
    $script:fakeCliVersion = '2.120.0'
    $script:fakePnpmVersion = '9.15.9'
    $script:fakeMigrationReads = 0
    $script:fakeCallRecords = [System.Collections.Generic.List[object]]::new()
    $script:fakeLinkChange = 'none'
    $script:fakePublishFailure = $false
    $script:fakeConfirmation = $expectedRef
    $script:fakeRoot = $testRepository
}

function Invoke-BackupTest([string]$Mode, [string]$OutputRoot = $syntheticOutputRoot) {
    $current = Get-Location
    try {
        Push-Location $temporaryRoot
        Invoke-BackupExport $expectedRef $Mode $OutputRoot
    }
    finally {
        Pop-Location
    }
    Assert-That ((Get-Location).Path -ceq $current.Path) 'Caller working directory was not restored.'
}

New-Item -ItemType Directory -Path $testScripts, $testMigrations, $testLinkDirectory, $syntheticOutputRoot -Force | Out-Null
Set-Content -LiteralPath (Join-Path $testRepository '.backup-validation-root') -Value $expectedRootMarker -Encoding ASCII

try {
    foreach ($file in @('backup-prod.ps1', 'backup-migration-manifest.json', 'recurring-tasks-local-acceptance.mjs')) {
        Copy-Item -LiteralPath (Join-Path $repositoryRoot "scripts\$file") -Destination $testScripts
    }
    foreach ($file in @('package.json', 'pnpm-lock.yaml')) {
        Copy-Item -LiteralPath (Join-Path $repositoryRoot $file) -Destination $testRepository
    }
    Get-ChildItem -LiteralPath (Join-Path $repositoryRoot 'supabase\migrations') -Filter '*.sql' -File |
        Copy-Item -Destination $testMigrations
    Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value $expectedRef -Encoding ASCII

    & git -C $testRepository init --quiet
    & git -C $testRepository config user.email 'backup-test@example.invalid'
    & git -C $testRepository config user.name 'Synthetic Backup Test'
    & git -C $testRepository config core.autocrlf true
    & git -C $testRepository add -- .backup-validation-root package.json pnpm-lock.yaml scripts supabase/migrations
    & git -C $testRepository commit --quiet -m 'synthetic source checkout'
    Assert-That ($LASTEXITCODE -eq 0) 'Failed to create the isolated synthetic source commit.'

    Get-ChildItem -LiteralPath $testMigrations -Filter '*.sql' -File | ForEach-Object {
        $content = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
        $canonicalContent = $content.Replace("`r`n", "`n").Replace("`r", "`n")
        [System.IO.File]::WriteAllText($_.FullName, $canonicalContent.Replace("`n", "`r`n"), [System.Text.UTF8Encoding]::new($false))
    }
    & git -C $testRepository add -- supabase/migrations
    Assert-That ($LASTEXITCODE -eq 0) 'Failed to stage line-ending-normalized migration sources in the synthetic checkout.'
    . (Join-Path $testScripts 'backup-prod.ps1') -ExpectedProjectRef $expectedRef -ExpectedSchemaMode 'recurrence-installed' -VerifyBackupDirectory (Join-Path $syntheticOutputRoot 'not-used')

    $nativeExecutable = $env:ComSpec
    $nativeCallerLocation = (Get-Location).Path
    $nativeCallerPreference = $ErrorActionPreference
    $nativeOutput = Invoke-BackupCli -Arguments @('/d', '/c', 'echo stdout-only') -Executable $nativeExecutable
    Assert-That ($nativeOutput.Trim() -ceq 'stdout-only') 'A native command did not preserve stdout-only output.'
    $script:checks += 1
    Write-Host 'PASS: actual native process stdout with exit code zero'

    $nativeOutput = Invoke-BackupCli -Arguments @('/d', '/c', 'echo synthetic diagnostic 1>&2 & echo valid-stdout') -Executable $nativeExecutable
    Assert-That ($nativeOutput.Trim() -ceq 'valid-stdout') 'Native stderr was not isolated from successful stdout.'
    $script:checks += 1
    Write-Host 'PASS: informational native stderr does not terminate a successful process'

    $failed = $false
    try {
        [void](Invoke-BackupCli -Arguments @('/d', '/c', 'echo synthetic failure diagnostic 1>&2 & exit /b 7') -Executable $nativeExecutable)
    }
    catch {
        $failed = $_.Exception.Message -match 'exit code 7'
    }
    Assert-That $failed 'A native process with stderr and exit code 7 was not rejected by its exit status.'
    $script:checks += 1
    Write-Host 'PASS: native stderr with nonzero exit code fails closed'

    $failed = $false
    try {
        [void](Invoke-BackupCli -Arguments @('/d', '/c', 'exit /b 9') -Executable $nativeExecutable)
    }
    catch {
        $failed = $_.Exception.Message -match 'exit code 9'
    }
    Assert-That $failed 'A native process without stderr and exit code 9 was not rejected.'
    $script:checks += 1
    Write-Host 'PASS: native nonzero exit code without stderr fails closed'

    $failed = $false
    try {
        [void](Invoke-BackupCli -Arguments @() -Executable (Join-Path $temporaryRoot 'missing-native-command.exe'))
    }
    catch {
        $failed = $_.Exception.Message -match 'unavailable'
    }
    Assert-That $failed 'A missing native executable was not rejected before invocation.'
    $script:checks += 1
    Write-Host 'PASS: missing native executable fails closed'

    $nativeVersion = Invoke-BackupCli -Arguments @('/d', '/c', 'echo version diagnostic 1>&2 & echo 2.120.0') -Executable $nativeExecutable
    $migrationBatchPath = Join-Path $temporaryRoot 'synthetic-migration-list.cmd'
    $migrationBatchLines = @('@echo off', '1>&2 echo migration diagnostic')
    foreach ($line in ((New-MigrationListOutput 'pre-recurrence') -split "`n")) {
        $escapedLine = $line.Replace('^', '^^').Replace('|', '^|').Replace('(', '^(').Replace(')', '^)')
        $migrationBatchLines += "echo $escapedLine"
    }
    $migrationBatchLines += 'exit /b 0'
    [System.IO.File]::WriteAllLines($migrationBatchPath, $migrationBatchLines, [System.Text.UTF8Encoding]::new($false))
    $nativeMigrationOutput = Invoke-BackupCli -Arguments @('/d', '/c', "`"$migrationBatchPath`"") -Executable $nativeExecutable
    $nativeMigrationBaseline = Get-MigrationBaseline $nativeMigrationOutput (Get-ApprovedMigrationManifest) 'pre-recurrence'
    Assert-That ($nativeVersion.Trim() -ceq '2.120.0' -and $nativeMigrationBaseline.installedMigrationNames.Count -eq 8 -and $nativeMigrationBaseline.pendingApprovedMigrationNames.Count -eq 13 -and ($nativeMigrationOutput -notmatch 'diagnostic')) 'Native diagnostics contaminated version or migration-list parsing.'
    $script:checks += 1
    Write-Host 'PASS: stdout remains parseable for CLI versions and migration lists'

    Assert-That ($ErrorActionPreference -ceq $nativeCallerPreference -and (Get-Location).Path -ceq $nativeCallerLocation) 'Native command invocation did not restore strict error handling and caller working directory.'
    $script:checks += 1
    Write-Host 'PASS: native command restores strict error handling and caller working directory'

    $crlfManifest = Get-ApprovedMigrationManifest
    Assert-That ($crlfManifest.approved.Count -eq 21) 'A clean CRLF Windows checkout failed the reviewed migration hash check.'
    $script:checks += 1
    Write-Host 'PASS: canonical migration hashes accept clean CRLF Windows checkouts'

    function Confirm-ExpectedProjectRef([string]$ExpectedRef) {
        if ($ExpectedRef -cne $script:fakeConfirmation) {
            throw 'Synthetic target confirmation mismatch.'
        }
        $script:confirmationObserved = $ExpectedRef
    }

    function pnpm {
        $Arguments = @($args | ForEach-Object { [string]$_ })
        $markerPath = Join-Path (Get-Location).Path '.backup-validation-root'
        $rootMarker = if (Test-Path -LiteralPath $markerPath -PathType Leaf) { (Get-Content -LiteralPath $markerPath -Raw).Trim() } else { '' }
        $record = [pscustomobject]@{ arguments = @($Arguments); rootMarker = $rootMarker }
        $script:fakeCallRecords.Add($record)

        if ($Arguments.Count -eq 1 -and $Arguments[0] -ceq '--version') {
            $global:LASTEXITCODE = 0
            return $script:fakePnpmVersion
        }
        if (($Arguments -join ' ') -ceq 'exec supabase --version') {
            $global:LASTEXITCODE = 0
            return $script:fakeCliVersion
        }
        if (($Arguments -join ' ') -match '^exec supabase migration list --linked') {
            $script:fakeMigrationReads += 1
            if ($script:fakeLinkChange -ceq 'before-dump' -and $script:fakeMigrationReads -eq 1) {
                Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value 'bbbbbbbbbbbbbbbbbbbb' -Encoding ASCII
            }
            $mode = $script:fakeMode
            if ($script:fakeLinkChange -ceq 'baseline-changed' -and $script:fakeMigrationReads -gt 1) {
                $mode = 'pre-recurrence'
            }
            $global:LASTEXITCODE = 0
            return New-MigrationListOutput $mode
        }
        if (($Arguments -join ' ') -match '^exec supabase db dump ') {
            if ($script:fakeDumpBehavior -ceq 'failure') {
                throw 'Synthetic CLI export failure.'
            }
            $fileIndex = [Array]::IndexOf($Arguments, '--file')
            $dumpPath = $Arguments[$fileIndex + 1]
            $dumpMode = if ($script:fakeMode -ceq 'pre-recurrence' -or $script:fakeDumpBehavior -ceq 'missing-recurrence') { 'pre-recurrence' } else { 'recurrence-installed' }
            $dumpText = Complete-TestDump $dumpMode
            if ($script:fakeDumpBehavior -ceq 'unterminated-copy') {
                $dumpText = $dumpText.Replace("\.`n-- PostgreSQL database dump complete", "-- PostgreSQL database dump complete")
            }
            [System.IO.File]::WriteAllText($dumpPath, $dumpText, [System.Text.UTF8Encoding]::new($false))
            if ($script:fakeLinkChange -ceq 'after-dump') {
                Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value 'bbbbbbbbbbbbbbbbbbbb' -Encoding ASCII
            }
            $global:LASTEXITCODE = 0
            return 'synthetic export completed'
        }

        throw "Unexpected pnpm invocation: $($Arguments -join ' ')"
    }

    function Publish-BackupDirectory([string]$PartialDirectory, [string]$CompletedDirectory) {
        if ($script:fakePublishFailure) {
            throw 'Synthetic publication failure.'
        }
        Move-Item -LiteralPath $PartialDirectory -Destination $CompletedDirectory -ErrorAction Stop
    }

    $base = Complete-TestDump 'pre-recurrence'
    $recurrence = Complete-TestDump 'recurrence-installed'
    Invoke-ExpectedDumpCheck 'empty-pre-recurrence' 'pre-recurrence' $base $true
    Invoke-ExpectedDumpCheck 'supported-supabase-replica-preamble' 'pre-recurrence' ("SET session_replication_role = replica;`n`n--`n" + $base) $true
    Invoke-ExpectedDumpCheck 'supported-session-reset-footer' 'pre-recurrence' ($base.Replace('\unrestrict synthetic-token', "RESET ALL;`n\unrestrict synthetic-token")) $true
    Invoke-ExpectedDumpCheck 'empty-recurrence' 'recurrence-installed' $recurrence $true
    Invoke-ExpectedDumpCheck 'legacy-fail-open-all-recurrence-missing' 'recurrence-installed' $base $false
    $partialRecurrence = (Complete-TestDump 'recurrence-installed').Replace("COPY recurrence_private.reconciliation_turns (id) FROM stdin;`n\.`n", '')
    Invoke-ExpectedDumpCheck 'partial-recurrence' 'recurrence-installed' $partialRecurrence $false
    Invoke-ExpectedDumpCheck 'unexpected-table' 'pre-recurrence' ($base.Replace('-- PostgreSQL database dump complete', "COPY public.unreviewed (id) FROM stdin;`n\.`n-- PostgreSQL database dump complete")) $false
    Invoke-ExpectedDumpCheck 'duplicate-copy' 'pre-recurrence' ($base.Replace('-- PostgreSQL database dump complete', "COPY public.tasks (id) FROM stdin;`n\.`n-- PostgreSQL database dump complete")) $false
    Invoke-ExpectedDumpCheck 'unterminated-copy' 'pre-recurrence' ($base.Replace("\.`n-- PostgreSQL database dump complete", '-- PostgreSQL database dump complete')) $false
    Invoke-ExpectedDumpCheck 'marker-before-sections' 'pre-recurrence' ($base.Replace('COPY public.projects', "-- PostgreSQL database dump complete`nCOPY public.projects").Replace("`n-- PostgreSQL database dump complete`n\unrestrict", "`n\unrestrict")) $false
    Invoke-ExpectedDumpCheck 'duplicate-marker' 'pre-recurrence' ($base.Replace('\unrestrict synthetic-token', "-- PostgreSQL database dump complete`n\unrestrict synthetic-token")) $false
    Invoke-ExpectedDumpCheck 'data-is-not-parsed-as-sql' 'pre-recurrence' (Complete-TestDump 'pre-recurrence' "-- PostgreSQL database dump complete`nCOPY public.tasks (id) FROM stdin;") $true
    Invoke-ExpectedDumpCheck 'unsupported-header' 'pre-recurrence' ($base.Replace('-- PostgreSQL database dump', '-- unsupported dump')) $false
    Invoke-ExpectedDumpCheck 'unsupported-supabase-preamble' 'pre-recurrence' ("SET session_replication_role = replica;`nSET statement_timeout = 0;`n" + $base) $false
    Invoke-ExpectedDumpCheck 'unexpected-content-after-footer' 'pre-recurrence' ($base.Replace('\unrestrict synthetic-token', "INSERT INTO public.tasks VALUES (1);`n\unrestrict synthetic-token")) $false

    $sentinelDirectory = Join-Path $syntheticOutputRoot 'app-data-existing'
    New-Item -ItemType Directory -Path $sentinelDirectory | Out-Null
    $sentinelPath = Join-Path $sentinelDirectory 'sentinel.txt'
    Set-Content -LiteralPath $sentinelPath -Value 'previous completed artifact' -Encoding ASCII
    $sentinelHash = (Get-FileHash -LiteralPath $sentinelPath -Algorithm SHA256).Hash

    Reset-FakeCli
    $script:confirmationObserved = $null
    Invoke-BackupTest 'recurrence-installed'
    $completed = @(Get-ChildItem -LiteralPath $syntheticOutputRoot -Directory | Where-Object { $_.Name -like 'app-data-*' -and $_.Name -ne 'app-data-existing' })
    Assert-That ($completed.Count -eq 1) 'Successful export did not publish exactly one new uniquely named backup.'
    Assert-That ($script:confirmationObserved -ceq $expectedRef) 'Interactive target confirmation boundary was not exercised.'
    Assert-That ((Get-FileHash -LiteralPath $sentinelPath -Algorithm SHA256).Hash -ceq $sentinelHash) 'A prior backup artifact changed.'
    Assert-That (($script:fakeCallRecords | Where-Object { $_.rootMarker -cne $expectedRootMarker }).Count -eq 0) 'CLI was not invoked from the exact synthetic repository root.'
    $dumpCall = $script:fakeCallRecords | Where-Object { ($_.arguments -join ' ') -match 'supabase db dump' } | Select-Object -First 1
    Assert-That (($dumpCall.arguments -contains '--linked') -and ($dumpCall.arguments -contains '--use-copy') -and ($dumpCall.arguments -contains '--schema')) 'Export CLI arguments differ from the reviewed command.'
    $manifestPath = Join-Path $completed[0].FullName 'backup-manifest.json'
    $dumpPath = Join-Path $completed[0].FullName 'application-data.sql'
    $publishedManifest = Assert-Manifest $manifestPath $dumpPath $expectedRef 'recurrence-installed'
    Assert-That ($publishedManifest.source.targetMigrationBaseline.pendingApprovedMigrationNames.Count -eq 0) 'Recurring migration provenance is incomplete.'
    Assert-That ($publishedManifest.schemaCoverage.expectedMode -ceq 'recurrence-installed') 'Expected schema mode was not stored.'
    Assert-ManifestTamperingRejected 'incorrect COPY section count' $manifestPath $dumpPath { param($manifest) $manifest.schemaCoverage.copySectionCount = 9 }
    Assert-ManifestTamperingRejected 'omitted empty-table coverage declaration' $manifestPath $dumpPath { param($manifest) $manifest.schemaCoverage.emptyTablesIncluded = $false }
    Assert-ManifestTamperingRejected 'changed deferred-migration hash' $manifestPath $dumpPath { param($manifest) $manifest.source.excludedMigrations[0].sha256 = 'f' * 64 }
    $script:checks += 1
    Write-Host 'PASS: full recurrence export orchestration, provenance, manifest, cwd restoration, and no-overwrite'

    Reset-FakeCli 'pre-recurrence'
    Invoke-BackupTest 'pre-recurrence' (Join-Path $temporaryRoot 'pre-backups')
    $preBackup = Get-ChildItem -LiteralPath (Join-Path $temporaryRoot 'pre-backups') -Directory | Select-Object -First 1
    $preManifest = Get-Content -LiteralPath (Join-Path $preBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($preManifest.source.targetMigrationBaseline.installedMigrationNames.Count -eq 8) 'Pre-recurrence baseline was mislabeled as recurrence-installed.'
    Assert-That ($preManifest.source.targetMigrationBaseline.pendingApprovedMigrationNames.Count -eq 13) 'Pending recurrence migrations are missing from the pre-recurrence manifest.'
    $script:checks += 1
    Write-Host 'PASS: predecessor-only expected mode records eight installed and thirteen pending migrations'

    Reset-FakeCli
    $script:fakeCliVersion = '9.9.9'
    $failed = $false
    try { Invoke-BackupTest 'recurrence-installed' (Join-Path $temporaryRoot 'cli-version-mismatch') } catch { $failed = $true }
    Assert-That ($failed -and !(Test-Path -LiteralPath (Join-Path $temporaryRoot 'cli-version-mismatch'))) 'CLI version mismatch must fail before creating a partial artifact.'
    $script:checks += 1
    Write-Host 'PASS: mismatched CLI version stops before export staging'

    $failureCases = @(
        @{ name = 'export-failure'; configure = { $script:fakeDumpBehavior = 'failure' } },
        @{ name = 'unexpected-incomplete-dump'; configure = { $script:fakeDumpBehavior = 'missing-recurrence' } },
        @{ name = 'unterminated-export'; configure = { $script:fakeDumpBehavior = 'unterminated-copy' } },
        @{ name = 'publication-failure'; configure = { $script:fakePublishFailure = $true } }
    )
    foreach ($case in $failureCases) {
        Reset-FakeCli
        & $case.configure
        $caseRoot = Join-Path $temporaryRoot $case.name
        $failed = $false
        try { Invoke-BackupTest 'recurrence-installed' $caseRoot } catch { $failed = $true }
        Assert-That $failed "$($case.name) should fail closed."
        $partial = @(Get-ChildItem -LiteralPath $caseRoot -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '.partial-*' })
        Assert-That ($partial.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $partial[0].FullName 'backup-manifest.failed.json'))) "$($case.name) did not preserve an explicit failed/partial artifact."
        $verificationFailed = $false
        try { Assert-Manifest (Join-Path $partial[0].FullName 'backup-manifest.failed.json') (Join-Path $partial[0].FullName 'application-data.sql') $expectedRef 'recurrence-installed' } catch { $verificationFailed = $true }
        Assert-That $verificationFailed 'A failed/partial artifact was accepted as complete.'
        $script:checks += 1
        Write-Host "PASS: $($case.name) remains non-restorable"
    }

    foreach ($change in @('before-dump', 'after-dump', 'baseline-changed')) {
        Reset-FakeCli
        $script:fakeLinkChange = $change
        $caseRoot = Join-Path $temporaryRoot "link-$change"
        $failed = $false
        try { Invoke-BackupTest 'recurrence-installed' $caseRoot } catch { $failed = $true }
        Assert-That $failed "A $change target change should fail closed."
        $script:checks += 1
        Write-Host "PASS: $change target/migration baseline change detected"
        Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value $expectedRef -Encoding ASCII
    }

    Reset-FakeCli
    $script:fakeConfirmation = 'bbbbbbbbbbbbbbbbbbbb'
    $failed = $false
    try { Invoke-BackupTest 'recurrence-installed' (Join-Path $temporaryRoot 'wrong-confirmation') } catch { $failed = $true }
    Assert-That ($failed -and $script:fakeCallRecords.Count -eq 0) 'Wrong confirmation must stop before any CLI invocation.'
    $script:checks += 1
    Write-Host 'PASS: rejected confirmation prevents CLI calls'

    Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value 'bbbbbbbbbbbbbbbbbbbb' -Encoding ASCII
    Reset-FakeCli
    $failed = $false
    try { Invoke-BackupTest 'recurrence-installed' (Join-Path $temporaryRoot 'wrong-linked-target') } catch { $failed = $true }
    Assert-That ($failed -and $script:fakeCallRecords.Count -eq 0) 'Mismatched linked target must stop before CLI invocation.'
    $script:checks += 1
    Write-Host 'PASS: mismatched target prevents CLI calls'
    Set-Content -LiteralPath (Join-Path $testLinkDirectory 'project-ref') -Value $expectedRef -Encoding ASCII

    $dirtyMigration = Join-Path $testMigrations '20261008000000_baseline.sql'
    Add-Content -LiteralPath $dirtyMigration -Value '-- synthetic dirty source'
    $failed = $false
    try { $null = Get-ApprovedMigrationManifest } catch { $failed = $true }
    Assert-That $failed 'Modified approved migration source should fail hash verification.'
    $script:checks += 1
    Write-Host 'PASS: migration source provenance is pinned to reviewed hashes'

    $backupSource = Join-Path $testScripts 'backup-prod.ps1'
    Add-Content -LiteralPath $backupSource -Value '# synthetic source modification'
    $failed = $false
    try { $null = Get-SourceProvenance (Get-ApprovedMigrationManifest) } catch { $failed = $true }
    Assert-That $failed 'Relevant backup-tool working-tree changes should be rejected.'
    $script:checks += 1
    Write-Host 'PASS: dirty relevant working tree is rejected'

    Write-Host "Synthetic backup validation and orchestration checks passed: $checks"
}
finally {
    if (Test-Path -LiteralPath $temporaryRoot) {
        Remove-Item -LiteralPath $temporaryRoot -Recurse -Force
    }
}

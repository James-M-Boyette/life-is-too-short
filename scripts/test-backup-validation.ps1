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

function Get-ApprovedEntriesDigest($Entries) {
    $canonical = ($Entries | ForEach-Object { "$($_.name):$($_.sha256)" }) -join "`n"
    $hasher = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($hasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($canonical)))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $hasher.Dispose()
    }
}

function Set-HistoricalManifest($Manifest, [string]$Mode) {
    $migrationManifest = Get-ApprovedMigrationManifest
    $Manifest.source.availableApprovedMigrations = @($migrationManifest.approved | Select-Object -First 22)
    $Manifest.source.migrationManifestSha256 = Get-ApprovedEntriesDigest $Manifest.source.availableApprovedMigrations
    $historicalNames = @($Manifest.source.availableApprovedMigrations | ForEach-Object { $_.name })
    $installedNames = if ($Mode -ceq 'pre-recurrence') { @($historicalNames[0..7]) } elseif ($Mode -ceq 'priority-installed') { @($historicalNames + $migrationManifest.priorityMigrations[0].name) } elseif ($Mode -ceq 'priority-customized') { @($historicalNames + $migrationManifest.priorityMigrations[0].name + $migrationManifest.priorityCustomizationMigrations[0].name) } else { $historicalNames }
    $Manifest.source.targetMigrationBaseline.installedMigrationNames = $installedNames
    $Manifest.source.targetMigrationBaseline.installedMigrationIds = @($installedNames | ForEach-Object { $_.Substring(0, 14) })
    $Manifest.source.targetMigrationBaseline.pendingApprovedMigrationNames = @($historicalNames | Where-Object { $_ -notin $installedNames })
    $Manifest.source.targetMigrationBaseline.pendingTaskPriorityMigrationNames = @($migrationManifest.priorityMigrations | Where-Object { $_.name -notin $installedNames } | ForEach-Object { $_.name })
    $Manifest.source.targetMigrationBaseline.pendingTaskPriorityCustomizationMigrationNames = @($migrationManifest.priorityCustomizationMigrations | Where-Object { $_.name -notin $installedNames } | ForEach-Object { $_.name })
}

function Complete-TestDump([string]$Mode, [string]$Data = '') {
    $tables = @(
        'public.projects', 'public.tasks', 'project_hierarchy_private.account_guards'
    )
    if ($Mode -ceq 'recurrence-installed' -or $Mode -ceq 'priority-installed' -or $Mode -ceq 'priority-customized') {
        $tables += @(
            'public.recurring_series', 'public.recurring_rule_versions',
            'recurrence_private.action_receipts', 'recurrence_private.completion_restart_origins',
            'recurrence_private.generation_progress', 'recurrence_private.reconciliation_budgets',
            'recurrence_private.reconciliation_turns'
        )
    }
    if ($Mode -ceq 'priority-installed') { $tables += 'public.task_priorities' }
    if ($Mode -ceq 'priority-customized') { $tables += @('public.task_priorities', 'public.task_priority_preferences') }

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
    $localNames = @($migrationManifest.approved | ForEach-Object { $_.name }) + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name }) + @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name }) + @($migrationManifest.excluded | ForEach-Object { $_.name })
    $installedNames = if ($Mode -ceq 'pre-recurrence') { @($migrationManifest.pre) } elseif ($Mode -ceq 'priority-installed') { @($migrationManifest.pre + $migrationManifest.recurrence + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name })) } elseif ($Mode -ceq 'priority-customized') { @($migrationManifest.pre + $migrationManifest.recurrence + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name }) + @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })) } else { @($migrationManifest.pre + $migrationManifest.recurrence) }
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

function New-BacktickMigrationListOutput([string]$Mode, [bool]$InstallDeferredMigration = $false) {
    $migrationManifest = Get-ApprovedMigrationManifest
    $localNames = @($migrationManifest.approved | ForEach-Object { $_.name }) + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name }) + @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name }) + @($migrationManifest.excluded | ForEach-Object { $_.name })
    $installedNames = if ($Mode -ceq 'pre-recurrence') { @($migrationManifest.pre) } elseif ($Mode -ceq 'priority-installed') { @($migrationManifest.pre + $migrationManifest.recurrence + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name })) } elseif ($Mode -ceq 'priority-customized') { @($migrationManifest.pre + $migrationManifest.recurrence + @($migrationManifest.priorityMigrations | ForEach-Object { $_.name }) + @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })) } else { @($migrationManifest.pre + $migrationManifest.recurrence) }
    $installedIds = @($installedNames | ForEach-Object { $_.Substring(0, 14) })
    if ($InstallDeferredMigration) {
        $installedIds += @($migrationManifest.excluded | ForEach-Object { $_.name.Substring(0, 14) })
    }
    $lines = @(
        '   Local            | Remote           | Time (UTC)',
        '  ------------------|------------------|-----------------------'
    )
    foreach ($name in $localNames) {
        $id = $name.Substring(0, 14)
        $localCell = '`' + $id + '`'
        $remoteCell = if ($id -in $installedIds) { '`' + $id + '`' } else { '` `' }
        $lines += "   $localCell | $remoteCell | ``2026-12-10 12:00:00``"
    }
    return $lines -join "`n"
}

function Assert-MigrationBaselineCheck([string]$Name, [string]$Output, [string]$Mode, [bool]$ShouldPass) {
    $succeeded = $true
    $result = $null
    $failureMessage = ''
    try {
        $result = Get-MigrationBaseline $Output (Get-ApprovedMigrationManifest) $Mode
    }
    catch {
        $succeeded = $false
        $failureMessage = $_.Exception.Message
    }
    Assert-That ($succeeded -eq $ShouldPass) "$Name expected pass=$ShouldPass, actual pass=$succeeded. $failureMessage"
    $script:checks += 1
    Write-Host "PASS: migration baseline $Name"
    return $result
}

function Assert-MigrationBaselineFailureContains([string]$Name, [string]$Output, [string]$Mode, [string]$ExpectedFailure) {
    $failureMessage = ''
    try {
        [void](Get-MigrationBaseline $Output (Get-ApprovedMigrationManifest) $Mode)
    }
    catch {
        $failureMessage = $_.Exception.Message
    }
    Assert-That ($failureMessage -like "*$ExpectedFailure*") "$Name did not fail for the expected reason. $failureMessage"
    $script:checks += 1
    Write-Host "PASS: migration baseline $Name"
}

$ownerSuppliedMigrationList = @'
   Local            | Remote           | Time (UTC)
  ------------------|------------------|-----------------------
   `20261008000000` | `20261008000000` | `2026-10-08 00:00:00`
   `20261008015654` | `20261008015654` | `2026-10-08 01:56:54`
   `20261024000602` | `20261024000602` | `2026-10-24 00:06:02`
   `20261029010526` | `20261029010526` | `2026-10-29 01:05:26`
   `20261109020000` | `20261109020000` | `2026-11-09 02:00:00`
   `20261109040000` | `20261109040000` | `2026-11-09 04:00:00`
   `20261109050000` | `20261109050000` | `2026-11-09 05:00:00`
   `20261109060000` | ` `              | `2026-11-09 06:00:00`
   `20261202000000` | `20261202000000` | `2026-12-02 00:00:00`
   `20261203000000` | ` `              | `2026-12-03 00:00:00`
   `20261203010000` | ` `              | `2026-12-03 01:00:00`
   `20261203020000` | ` `              | `2026-12-03 02:00:00`
   `20261203030000` | ` `              | `2026-12-03 03:00:00`
   `20261203040000` | ` `              | `2026-12-03 04:00:00`
   `20261203050000` | ` `              | `2026-12-03 05:00:00`
   `20261203060000` | ` `              | `2026-12-03 06:00:00`
   `20261203070000` | ` `              | `2026-12-03 07:00:00`
   `20261203080000` | ` `              | `2026-12-03 08:00:00`
   `20261203090000` | ` `              | `2026-12-03 09:00:00`
   `20261207000000` | ` `              | `2026-12-07 00:00:00`
   `20261207010000` | ` `              | `2026-12-07 01:00:00`
   `20261208000000` | ` `              | `2026-12-08 00:00:00`
'@

# Historical owner output predates the conversion-stop, priority, and RPC-compatibility migrations.
# Add those IDs only for synthetic current-manifest tests; this is not owner evidence.
$currentSyntheticMigrationList = $ownerSuppliedMigrationList.TrimEnd() + "`n   ``20261216000000`` | `` `` | ``2026-12-16 00:00:00```n   ``20261217000000`` | `` `` | ``2026-12-17 00:00:00```n   ``20261220000000`` | `` `` | ``2026-12-20 00:00:00```n   ``20261221000000`` | `` `` | ``2026-12-21 00:00:00``"

$syntheticMissingWorkingSetMigrationList = [regex]::Replace(
    $currentSyntheticMigrationList,
    '(?m)^   `20261207010000` \| ` ` +\| `2026-12-07 01:00:00`\r?\n?',
    ''
)

function Reset-FakeCli([string]$Mode = 'recurrence-installed') {
    $script:fakeMode = $Mode
    $script:fakeMigrationListOutput = New-MigrationListOutput $Mode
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
    foreach ($file in @('backup-prod.ps1', 'backup-contract.ps1', 'backup-migration-manifest.json', 'recurring-tasks-local-acceptance.mjs')) {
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
    Assert-That ($nativeVersion.Trim() -ceq '2.120.0' -and $nativeMigrationBaseline.installedMigrationNames.Count -eq 8 -and $nativeMigrationBaseline.pendingApprovedMigrationNames.Count -eq 15 -and ($nativeMigrationOutput -notmatch 'diagnostic')) 'Native diagnostics contaminated version or migration-list parsing.'
    $script:checks += 1
    Write-Host 'PASS: stdout remains parseable for CLI versions and migration lists'

    [void](Assert-MigrationBaselineFailureContains 'rejects historical owner output that predates four later local migrations' $ownerSuppliedMigrationList 'pre-recurrence' 'Local CLI migration rows differ from the exact reviewed source manifest.')
    $currentBaseline = Assert-MigrationBaselineCheck 'accepts a synthetic current table based on owner output plus the four later local migrations' $currentSyntheticMigrationList 'pre-recurrence' $true
    Assert-That ($currentBaseline.localMigrationIds.Count -eq 26 -and $currentBaseline.installedMigrationNames.Count -eq 8 -and $currentBaseline.pendingApprovedMigrationNames.Count -eq 15 -and $currentBaseline.pendingTaskPriorityMigrationNames.Count -eq 1 -and $currentBaseline.pendingTaskPriorityCustomizationMigrationNames.Count -eq 1 -and $currentBaseline.excludedMigrationNames.Count -eq 1) 'Synthetic current table did not establish the exact 26-local / 8-installed / 15-pending-recurrence / 2-pending-priority / 1-deferred inventory.'
    $script:checks += 1
    Write-Host 'PASS: synthetic current table establishes 26 local / 8 installed / 15 pending recurrence / 2 pending priority migrations / 1 deferred'

    $recurrenceList = New-BacktickMigrationListOutput 'recurrence-installed'
    $recurrenceBaseline = Assert-MigrationBaselineCheck 'accepts complete recurrence installation with wrapped cells' $recurrenceList 'recurrence-installed' $true
    Assert-That ($recurrenceBaseline.installedMigrationNames.Count -eq 23 -and $recurrenceBaseline.pendingApprovedMigrationNames.Count -eq 0 -and $recurrenceBaseline.excludedMigrationNames.Count -eq 1) 'Recurrence baseline did not retain exact installed/pending/deferred state.'
    $script:checks += 1
    Write-Host 'PASS: recurrence-installed baseline preserves deferred Broadcast exclusion'

    $priorityBaseline = Assert-MigrationBaselineCheck 'accepts the separate task-priority installation mode' (New-BacktickMigrationListOutput 'priority-installed') 'priority-installed' $true
    Assert-That ($priorityBaseline.installedMigrationNames.Count -eq 24 -and $priorityBaseline.pendingApprovedMigrationNames.Count -eq 0 -and $priorityBaseline.pendingTaskPriorityMigrationNames.Count -eq 0) 'Task-priority baseline did not establish 24 installed migrations.'
    [void](Invoke-ExpectedDumpCheck 'priority-installed-complete' 'priority-installed' (Complete-TestDump 'priority-installed') $true)
    [void](Invoke-ExpectedDumpCheck 'priority-installed-missing-priority-table' 'priority-installed' (Complete-TestDump 'recurrence-installed') $false)
    $customizedBaseline = Assert-MigrationBaselineCheck 'accepts the separate task-priority customization migration mode' (New-BacktickMigrationListOutput 'priority-customized') 'priority-customized' $true
    Assert-That ($customizedBaseline.installedMigrationNames.Count -eq 25 -and $customizedBaseline.pendingTaskPriorityCustomizationMigrationNames.Count -eq 0) 'Customized-priority baseline did not establish 25 installed migrations.'
    [void](Invoke-ExpectedDumpCheck 'priority-customized-complete' 'priority-customized' (Complete-TestDump 'priority-customized') $true)
    [void](Invoke-ExpectedDumpCheck 'priority-customized-missing-preferences' 'priority-customized' (Complete-TestDump 'priority-installed') $false)

    $remoteOnlyUnexpected = $recurrenceList + "`n   `` `` | ``99999999999999`` | ``2026-12-10 12:00:00``"
    [void](Assert-MigrationBaselineCheck 'rejects a remote-only unexpected migration' $remoteOnlyUnexpected 'recurrence-installed' $false)
    [void](Assert-MigrationBaselineFailureContains 'rejects a synthetic table missing the working-set read migration' $syntheticMissingWorkingSetMigrationList 'pre-recurrence' 'Local CLI migration rows differ from the exact reviewed source manifest.')
    $currentRows = @($currentSyntheticMigrationList -split '\r?\n' | Where-Object { ![string]::IsNullOrWhiteSpace($_) })
    $currentTableNoTrailingLine = $currentRows -join "`n"
    $extraLocal = $currentTableNoTrailingLine + "`n   ``99999999999999`` | `` `` | ``2026-12-10 12:00:00``"
    [void](Assert-MigrationBaselineCheck 'rejects an extra local migration' $extraLocal 'pre-recurrence' $false)
    [void](Assert-MigrationBaselineCheck 'rejects duplicate migration identifiers' ($currentTableNoTrailingLine + "`n" + $currentRows[2]) 'pre-recurrence' $false)
    [void](Assert-MigrationBaselineCheck 'rejects malformed rows instead of skipping them' ($currentTableNoTrailingLine + "`nmalformed migration row") 'pre-recurrence' $false)
    [void](Assert-MigrationBaselineCheck 'rejects malformed backtick wrapping' ($currentTableNoTrailingLine.Replace('`20261008000000`', '`20261008000000')) 'pre-recurrence' $false)
    [void](Assert-MigrationBaselineCheck 'rejects partial recurrence installation' (New-BacktickMigrationListOutput 'pre-recurrence') 'recurrence-installed' $false)
    [void](Assert-MigrationBaselineCheck 'rejects installed deferred Broadcast migration' (New-BacktickMigrationListOutput 'recurrence-installed' $true) 'recurrence-installed' $false)

    $currentCrlf = $currentSyntheticMigrationList.Replace("`r`n", "`n").Replace("`n", "`r`n")
    $currentWhitespace = "`r`n`r`n  " + $currentCrlf.Replace("`r`n", "`r`n  ") + "`r`n`r`n  "
    [void](Assert-MigrationBaselineCheck 'accepts CRLF rows and surrounding whitespace' $currentWhitespace 'pre-recurrence' $true)
    [void](Assert-MigrationBaselineCheck 'accepts the supported box-drawing separator' ($currentSyntheticMigrationList.Replace('|', [string][char]0x2502)) 'pre-recurrence' $true)
    [void](Assert-MigrationBaselineCheck 'retains the previously supported unwrapped table' (New-MigrationListOutput 'pre-recurrence') 'pre-recurrence' $true)
    [void](Assert-MigrationBaselineCheck 'rejects invalid calendar timestamps' ($currentSyntheticMigrationList.Replace('2026-10-08 00:00:00', '2026-13-08 00:00:00')) 'pre-recurrence' $false)
    Assert-MigrationBaselineFailureContains 'rejects migration identifiers that are not fourteen digits' ($currentTableNoTrailingLine.Replace('`20261008000000`', '`2026100800000`')) 'pre-recurrence' 'invalid migration identifier'
    [void](Assert-MigrationBaselineCheck 'rejects unexpected columns' ($currentSyntheticMigrationList.Replace('Local            | Remote           | Time (UTC)', 'Local | Remote | Time (UTC) | Extra')) 'pre-recurrence' $false)

    $currentTablePath = Join-Path $temporaryRoot 'synthetic-current-migration-list.txt'
    [System.IO.File]::WriteAllText($currentTablePath, $currentSyntheticMigrationList, [System.Text.UTF8Encoding]::new($false))
    $capturedCurrentTable = Invoke-BackupCli -Arguments @('/d', '/c', "type `"$currentTablePath`"") -Executable $nativeExecutable
    $capturedCurrentBaseline = Assert-MigrationBaselineCheck 'parses the synthetic current table through the native process boundary' $capturedCurrentTable 'pre-recurrence' $true
    Assert-That ($capturedCurrentBaseline.localMigrationIds.Count -eq 26 -and $capturedCurrentBaseline.installedMigrationNames.Count -eq 8 -and $capturedCurrentBaseline.pendingApprovedMigrationNames.Count -eq 15 -and $capturedCurrentBaseline.pendingTaskPriorityMigrationNames.Count -eq 1 -and $capturedCurrentBaseline.pendingTaskPriorityCustomizationMigrationNames.Count -eq 1 -and $capturedCurrentBaseline.excludedMigrationNames.Count -eq 1) 'Native process changed the synthetic current 26/8/15/2/1 baseline.'
    $script:checks += 1
    Write-Host 'PASS: actual cmd.exe stdout parses the synthetic current migration table'

    Assert-That ($ErrorActionPreference -ceq $nativeCallerPreference -and (Get-Location).Path -ceq $nativeCallerLocation) 'Native command invocation did not restore strict error handling and caller working directory.'
    $script:checks += 1
    Write-Host 'PASS: native command restores strict error handling and caller working directory'

    $crlfManifest = Get-ApprovedMigrationManifest
    Assert-That ($crlfManifest.approved.Count -eq 23) 'A clean CRLF Windows checkout failed the reviewed migration hash check.'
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
                $global:LASTEXITCODE = 0
                return New-MigrationListOutput $mode
            }
            $global:LASTEXITCODE = 0
            return $script:fakeMigrationListOutput
        }
        if (($Arguments -join ' ') -match '^exec supabase db dump ') {
            if ($script:fakeDumpBehavior -ceq 'failure') {
                throw 'Synthetic CLI export failure.'
            }
            $fileIndex = [Array]::IndexOf($Arguments, '--file')
            $dumpPath = $Arguments[$fileIndex + 1]
    $dumpMode = if ($script:fakeDumpBehavior -ceq 'missing-recurrence') { 'pre-recurrence' } else { $script:fakeMode }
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
    Assert-That (($dumpCall.arguments -contains '--linked') -and ($dumpCall.arguments -contains '--use-copy') -and ($dumpCall.arguments -contains '--schema') -and ($dumpCall.arguments -contains '--exclude') -and ($dumpCall.arguments -contains 'recurrence_private.conversion_controls')) 'Export CLI arguments differ from the reviewed command or omitted the operational-state exclusion.'
    $manifestPath = Join-Path $completed[0].FullName 'backup-manifest.json'
    $dumpPath = Join-Path $completed[0].FullName 'application-data.sql'
    $publishedManifest = Assert-Manifest $manifestPath $dumpPath $expectedRef 'recurrence-installed'
    Assert-That ($publishedManifest.source.targetMigrationBaseline.pendingApprovedMigrationNames.Count -eq 0) 'Recurring migration provenance is incomplete.'
    Assert-That ($publishedManifest.schemaCoverage.expectedMode -ceq 'recurrence-installed') 'Expected schema mode was not stored.'
    $currentApprovedNames = @($publishedManifest.source.availableApprovedMigrations | ForEach-Object { $_.name })
    Assert-That ($currentApprovedNames.Count -eq 23 -and $currentApprovedNames[-1] -ceq '20261221000000_fix_recurring_rpc_conflict_sqlstates.sql') 'New backup artifact did not retain the exact 23-file approved recurrence inventory.'
    $script:checks += 1
    Write-Host 'PASS: current backup artifact verifies the exact 23-file recurrence inventory'
    Assert-ManifestTamperingRejected 'incorrect COPY section count' $manifestPath $dumpPath { param($manifest) $manifest.schemaCoverage.copySectionCount = 9 }
    Assert-ManifestTamperingRejected 'omitted empty-table coverage declaration' $manifestPath $dumpPath { param($manifest) $manifest.schemaCoverage.emptyTablesIncluded = $false }
    Assert-ManifestTamperingRejected 'changed deferred-migration hash' $manifestPath $dumpPath { param($manifest) $manifest.source.excludedMigrations[0].sha256 = 'f' * 64 }
    $script:checks += 1
    Write-Host 'PASS: full recurrence export orchestration, provenance, manifest, cwd restoration, and no-overwrite'

    Reset-FakeCli 'pre-recurrence'
    $script:fakeMigrationListOutput = $capturedCurrentTable
    $syntheticFormatOutputRoot = Join-Path $temporaryRoot 'synthetic-format-backups'
    Invoke-BackupTest 'pre-recurrence' $syntheticFormatOutputRoot
    $syntheticFormatBackup = Get-ChildItem -LiteralPath $syntheticFormatOutputRoot -Directory | Select-Object -First 1
    $syntheticFormatManifest = Get-Content -LiteralPath (Join-Path $syntheticFormatBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($syntheticFormatManifest.status -ceq 'complete_validated' -and $syntheticFormatManifest.source.targetMigrationBaseline.installedMigrationNames.Count -eq 8 -and $syntheticFormatManifest.source.targetMigrationBaseline.pendingApprovedMigrationNames.Count -eq 15) 'Synthetic current migration table did not complete safe pre-recurrence backup orchestration.'
    $script:checks += 1
    Write-Host 'PASS: synthetic current table completes backup orchestration and validated manifest publication'

    Reset-FakeCli 'pre-recurrence'
    Invoke-BackupTest 'pre-recurrence' (Join-Path $temporaryRoot 'pre-backups')
    $preBackup = Get-ChildItem -LiteralPath (Join-Path $temporaryRoot 'pre-backups') -Directory | Select-Object -First 1
    $preManifest = Get-Content -LiteralPath (Join-Path $preBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($preManifest.source.targetMigrationBaseline.installedMigrationNames.Count -eq 8) 'Pre-recurrence baseline was mislabeled as recurrence-installed.'
    Assert-That ($preManifest.source.targetMigrationBaseline.pendingApprovedMigrationNames.Count -eq 15) 'Pending recurrence migrations are missing from the pre-recurrence manifest.'
    $script:checks += 1
    Write-Host 'PASS: predecessor-only expected mode records eight installed and fifteen pending migrations'

    Reset-FakeCli 'priority-installed'
    $priorityOutputRoot = Join-Path $temporaryRoot 'priority-backups'
    Invoke-BackupTest 'priority-installed' $priorityOutputRoot
    $priorityBackup = Get-ChildItem -LiteralPath $priorityOutputRoot -Directory | Select-Object -First 1
    $priorityManifest = Get-Content -LiteralPath (Join-Path $priorityBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($priorityManifest.schemaCoverage.expectedMode -ceq 'priority-installed' -and $priorityManifest.schemaCoverage.observedTables -contains 'public.task_priorities' -and $priorityManifest.source.targetMigrationBaseline.installedMigrationNames.Count -eq 24) 'Priority-installed backup did not include its durable catalog and exact migration mode.'
    $priorityDumpCall = $script:fakeCallRecords | Where-Object { ($_.arguments -join ' ') -match 'supabase db dump' } | Select-Object -First 1
    Assert-That (($priorityDumpCall.arguments -contains 'recurrence_private.conversion_controls') -and ($priorityDumpCall.arguments -contains '--exclude')) 'Priority backup must continue excluding operational conversion state.'
    $script:checks += 1
    Write-Host 'PASS: priority-installed backup coverage and operational-state exclusion'

    Reset-FakeCli 'priority-customized'
    $customizedOutputRoot = Join-Path $temporaryRoot 'priority-customized-backups'
    Invoke-BackupTest 'priority-customized' $customizedOutputRoot
    $customizedBackup = Get-ChildItem -LiteralPath $customizedOutputRoot -Directory | Select-Object -First 1
    $customizedManifest = Get-Content -LiteralPath (Join-Path $customizedBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($customizedManifest.schemaCoverage.expectedMode -ceq 'priority-customized' -and $customizedManifest.schemaCoverage.observedTables -contains 'public.task_priorities' -and $customizedManifest.schemaCoverage.observedTables -contains 'public.task_priority_preferences' -and $customizedManifest.source.targetMigrationBaseline.installedMigrationNames.Count -eq 25) 'Priority-customized backup did not include the durable catalog, preference and exact migration mode.'
    $historicalCases = @(
        @{ mode = 'pre-recurrence'; directory = $preBackup.FullName; count = 8 },
        @{ mode = 'recurrence-installed'; directory = $completed[0].FullName; count = 22 },
        @{ mode = 'priority-installed'; directory = $priorityBackup.FullName; count = 23 },
        @{ mode = 'priority-customized'; directory = $customizedBackup.FullName; count = 24 }
    )
    $historicalManifestPath = Join-Path $temporaryRoot 'historical-manifest.json'
    foreach ($historicalCase in $historicalCases) {
        $historicalManifest = Get-Content -LiteralPath (Join-Path $historicalCase.directory 'backup-manifest.json') -Raw | ConvertFrom-Json
        Set-HistoricalManifest $historicalManifest $historicalCase.mode
        [System.IO.File]::WriteAllText($historicalManifestPath, ($historicalManifest | ConvertTo-Json -Depth 16), [System.Text.UTF8Encoding]::new($false))
        $historicalAccepted = Assert-Manifest $historicalManifestPath (Join-Path $historicalCase.directory 'application-data.sql') $expectedRef $historicalCase.mode
        Assert-That ($historicalAccepted.source.availableApprovedMigrations.Count -eq 22 -and $historicalAccepted.source.targetMigrationBaseline.installedMigrationNames.Count -eq $historicalCase.count) "Previously accepted historical '$($historicalCase.mode)' migration boundary was not retained."
        $script:checks += 1
        Write-Host "PASS: historical $($historicalCase.count)-migration $($historicalCase.mode) artifact verifies with exact 22-file recurrence prefix"
    }
    $historicalTampered = Get-Content -LiteralPath $historicalManifestPath -Raw | ConvertFrom-Json
    $historicalTampered.source.availableApprovedMigrations = @($historicalTampered.source.availableApprovedMigrations | Select-Object -Skip 1)
    $historicalTampered.source.migrationManifestSha256 = Get-ApprovedEntriesDigest $historicalTampered.source.availableApprovedMigrations
    [System.IO.File]::WriteAllText($historicalManifestPath, ($historicalTampered | ConvertTo-Json -Depth 16), [System.Text.UTF8Encoding]::new($false))
    $historicalBoundaryRejected = $false
    try { [void](Assert-Manifest $historicalManifestPath (Join-Path $customizedBackup.FullName 'application-data.sql') $expectedRef 'priority-customized') } catch { $historicalBoundaryRejected = $true }
    Assert-That $historicalBoundaryRejected 'Historical artifact with a missing predecessor migration was accepted.'
    $script:checks += 1
    Write-Host 'PASS: historical verification rejects any altered 22-file migration prefix'
    $script:checks += 1
    Write-Host 'PASS: priority-customized backup coverage'

    Reset-FakeCli 'priority-customized'
    Invoke-BackupTest 'auto' (Join-Path $temporaryRoot 'auto-detected-backups')
    $autoBackup = Get-ChildItem -LiteralPath (Join-Path $temporaryRoot 'auto-detected-backups') -Directory -Filter 'app-data-*' | Select-Object -First 1
    $autoManifest = Get-Content -LiteralPath (Join-Path $autoBackup.FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
    Assert-That ($autoManifest.source.targetMigrationBaseline.mode -ceq 'priority-customized') "Automatic mode did not persist the exact detected migration baseline (actual: $($autoManifest.source.targetMigrationBaseline.mode))."
    $script:checks += 1
    Write-Host 'PASS: export auto-detects and records the exact priority-customized baseline'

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

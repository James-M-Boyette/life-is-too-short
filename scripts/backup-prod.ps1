[CmdletBinding(DefaultParameterSetName = 'Export')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Export')]
    [Parameter(Mandatory = $true, ParameterSetName = 'Validate')]
    [Parameter(Mandatory = $true, ParameterSetName = 'Verify')]
    [ValidatePattern('^[a-z0-9]{20}$')]
    [string]$ExpectedProjectRef,

    [Parameter(Mandatory = $true, ParameterSetName = 'Export')]
    [Parameter(Mandatory = $true, ParameterSetName = 'Validate')]
    [Parameter(Mandatory = $true, ParameterSetName = 'Verify')]
    [ValidateSet('pre-recurrence', 'recurrence-installed', 'priority-installed', 'priority-customized')]
    [string]$ExpectedSchemaMode,

    [Parameter(Mandatory = $true, ParameterSetName = 'Validate')]
    [string]$ValidateDumpPath,

    [Parameter(Mandatory = $true, ParameterSetName = 'Verify')]
    [string]$VerifyBackupDirectory,

    [string]$BackupRoot = 'D:\Coding - Code Files\+_DATA_BACKUPS\LifeIsTooShort'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:BackupRootPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script:MigrationManifestPath = Join-Path $PSScriptRoot 'backup-migration-manifest.json'

function Get-ExpectedTables([string]$Mode) {
    $base = @(
        'public.projects',
        'public.tasks',
        'project_hierarchy_private.account_guards'
    )
    $recurrence = @(
        'public.recurring_series',
        'public.recurring_rule_versions',
        'recurrence_private.action_receipts',
        'recurrence_private.completion_restart_origins',
        'recurrence_private.generation_progress',
        'recurrence_private.reconciliation_budgets',
        'recurrence_private.reconciliation_turns'
    )

    if ($Mode -ceq 'pre-recurrence') {
        return $base
    }

    if ($Mode -ceq 'priority-installed') {
        return @($base + $recurrence + 'public.task_priorities')
    }

    if ($Mode -ceq 'priority-customized') {
        return @($base + $recurrence + 'public.task_priorities' + 'public.task_priority_preferences')
    }

    return @($base + $recurrence)
}

function Get-CanonicalFileSha256([string]$Path) {
    $content = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $canonicalContent = $content.Replace("`r`n", "`n").Replace("`r", "`n")
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($canonicalContent)
        return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

function Get-ApprovedMigrationManifest {
    if (!(Test-Path -LiteralPath $script:MigrationManifestPath -PathType Leaf)) {
        throw 'The explicit approved migration manifest is missing.'
    }

    $manifest = Get-Content -LiteralPath $script:MigrationManifestPath -Raw | ConvertFrom-Json
    if ($manifest.manifestVersion -ne 1) {
        throw 'The approved migration manifest version is unsupported.'
    }

    $approved = @($manifest.approvedMigrationFiles)
    $pre = @($manifest.preRecurrenceMigrationNames)
    $recurrence = @($manifest.recurrenceMigrationNames)
    $priorityMigrations = @($manifest.taskPriorityMigrationFiles)
    $priorityCustomizationMigrations = @($manifest.taskPriorityCustomizationMigrationFiles)
    $excluded = @($manifest.excludedMigrationFiles)
    if ($pre.Count -ne 8 -or $recurrence.Count -ne 15 -or $approved.Count -ne 23 -or $priorityMigrations.Count -ne 1 -or $priorityCustomizationMigrations.Count -ne 1 -or $excluded.Count -ne 1) {
        throw 'The explicit migration manifest does not match the reviewed 8 + 15 migration baseline.'
    }
    if ($excluded[0].name -cne '20261109060000_add_private_task_broadcast.sql') {
        throw 'The deferred Broadcast migration exclusion changed; review is required.'
    }
    if ((@($pre + $recurrence) -join "`n") -cne (@($approved | ForEach-Object { $_.name }) -join "`n")) {
        throw 'Predecessor and recurrence migration groups do not match the approved manifest order.'
    }

    $acceptancePath = Join-Path $script:BackupRootPath 'scripts\recurring-tasks-local-acceptance.mjs'
    $acceptanceSource = Get-Content -LiteralPath $acceptancePath -Raw
    $acceptanceMatch = [regex]::Match($acceptanceSource, 'const migrations\s*=\s*\[(.*?)\];', [System.Text.RegularExpressions.RegexOptions]::Singleline)
    if (!$acceptanceMatch.Success) {
        throw 'The approved local acceptance migration manifest cannot be read.'
    }
    $acceptanceNames = @([regex]::Matches($acceptanceMatch.Groups[1].Value, '([0-9]{14}_[A-Za-z0-9_-]+\.sql)') | ForEach-Object { $_.Groups[1].Value })
    if (($acceptanceNames -join "`n") -cne (@($approved | ForEach-Object { $_.name }) -join "`n")) {
        throw 'The backup allowlist differs from the approved recurring-task local acceptance manifest.'
    }

    $migrationDirectory = Join-Path $script:BackupRootPath 'supabase\migrations'
    $diskFiles = @(Get-ChildItem -LiteralPath $migrationDirectory -Filter '*.sql' -File | Sort-Object Name)
    $manifestNames = @($approved | ForEach-Object { $_.name }) + @($priorityMigrations | ForEach-Object { $_.name }) + @($priorityCustomizationMigrations | ForEach-Object { $_.name }) + @($excluded | ForEach-Object { $_.name })
    if (($diskFiles.Name -join "`n") -cne (@($manifestNames | Sort-Object) -join "`n")) {
        throw 'The migration directory contains added or missing files outside the exact reviewed manifest.'
    }

    foreach ($entry in @($approved + $priorityMigrations + $priorityCustomizationMigrations + $excluded)) {
        $path = Join-Path $migrationDirectory $entry.name
        $actualHash = Get-CanonicalFileSha256 $path
        if ($actualHash -cne [string]$entry.sha256) {
            throw "Migration source differs from the reviewed hash: $($entry.name)."
        }
    }

    $canonical = ($approved | ForEach-Object { "$($_.name):$($_.sha256)" }) -join "`n"
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $manifestHash = ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($canonical)))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }

    return [ordered]@{
        raw = $manifest
        approved = $approved
        pre = $pre
        recurrence = $recurrence
        priorityMigrations = $priorityMigrations
        priorityCustomizationMigrations = $priorityCustomizationMigrations
        excluded = $excluded
        sha256 = $manifestHash
    }
}

function Get-SourceProvenance($MigrationManifest) {
    $trackedPaths = @(
        'package.json',
        'pnpm-lock.yaml',
        'scripts/backup-prod.ps1',
        'scripts/backup-migration-manifest.json',
        'scripts/recurring-tasks-local-acceptance.mjs',
        'supabase/migrations'
    )
    $statusResult = Invoke-BackupNativeCommand 'git' (@('-C', $script:BackupRootPath, 'status', '--porcelain', '--untracked-files=all', '--') + $trackedPaths)
    if ($statusResult.ExitCode -ne 0 -or $statusResult.Output.Length -gt 0) {
        throw 'Relevant migration, backup tool, package or lockfile sources have working-tree differences; commit or resolve them before backup.'
    }

    $commitResult = Invoke-BackupNativeCommand 'git' @('-C', $script:BackupRootPath, 'rev-parse', 'HEAD')
    $commit = $commitResult.Output
    if ($commitResult.ExitCode -ne 0 -or $commit -notmatch '^[a-f0-9]{40}$') {
        throw 'The exact source commit could not be established.'
    }

    $package = Get-Content -LiteralPath (Join-Path $script:BackupRootPath 'package.json') -Raw | ConvertFrom-Json
    if ($package.packageManager -cne 'pnpm@9.15.9' -or $package.devDependencies.supabase -cne '^2.120.0') {
        throw 'Package-manager or Supabase CLI declarations differ from the reviewed toolchain.'
    }

    return [ordered]@{
        commit = $commit.Trim()
        workingTreeCleanRelevant = $true
        relevantWorkingTreeDifferences = @()
        migrationManifestSha256 = $MigrationManifest.sha256
        availableApprovedMigrations = @($MigrationManifest.approved)
        availableTaskPriorityMigrations = @($MigrationManifest.priorityMigrations)
        availableTaskPriorityCustomizationMigrations = @($MigrationManifest.priorityCustomizationMigrations)
        excludedMigrations = @($MigrationManifest.excluded)
        packageManager = 'pnpm@9.15.9'
        lockedSupabaseCliPackage = '^2.120.0'
        migrationSourceFilesClean = $true
        backupToolSourceClean = $true
    }
}

function Remove-SupabaseMigrationCellQuoting([string]$Cell, [int]$LineNumber, [string]$ColumnName) {
    $value = $Cell.Trim()
    if ($value.Contains('`')) {
        if ($value.Length -lt 2 -or $value[0] -cne '`' -or $value[$value.Length - 1] -cne '`') {
            throw "Supabase migration list has malformed quoting in the $ColumnName column at line $LineNumber."
        }
        $value = $value.Substring(1, $value.Length - 2).Trim()
        if ($value.Contains('`')) {
            throw "Supabase migration list has malformed quoting in the $ColumnName column at line $LineNumber."
        }
    }

    return $value
}

function Get-MigrationBaseline([string]$Output, $MigrationManifest, [string]$Mode) {
    $rows = [System.Collections.Generic.List[object]]::new()
    $hasHeader = $false
    $hasDivider = $false
    $trailingBlankLine = $false
    $lineNumber = 0
    $columnSeparatorPattern = '(?:\||' + [regex]::Escape([string][char]0x2502) + ')'
    foreach ($line in ($Output -split '\r?\n')) {
        $lineNumber += 1
        if ([string]::IsNullOrWhiteSpace($line)) {
            if ($rows.Count -gt 0) {
                $trailingBlankLine = $true
            }
            continue
        }
        if ($trailingBlankLine) {
            throw "Supabase migration list has non-empty content after its table at line $lineNumber."
        }

        $cells = @($line.Trim() -split ('\s*' + $columnSeparatorPattern + '\s*'))
        if (!$hasHeader) {
            if ($cells.Count -ne 3 -or
                $cells[0].Trim() -ine 'Local' -or
                $cells[1].Trim() -ine 'Remote' -or
                $cells[2].Trim() -ine 'Time (UTC)') {
                throw 'Supabase migration list output did not match the supported pinned CLI table format.'
            }
            $hasHeader = $true
            continue
        }

        if ($cells.Count -ne 3) {
            throw "Supabase migration list has an unexpected column count at line $lineNumber."
        }

        $cells = @($cells | ForEach-Object { $_.Trim() })
        if (($cells | Where-Object { $_ -notmatch '^-+$' }).Count -eq 0) {
            if ($hasDivider -or $rows.Count -gt 0) {
                throw "Supabase migration list has an unexpected table divider at line $lineNumber."
            }
            $hasDivider = $true
            continue
        }

        $localId = Remove-SupabaseMigrationCellQuoting $cells[0] $lineNumber 'local'
        $remoteId = Remove-SupabaseMigrationCellQuoting $cells[1] $lineNumber 'remote'
        $timestamp = Remove-SupabaseMigrationCellQuoting $cells[2] $lineNumber 'timestamp'
        if (($localId -and $localId -cnotmatch '^\d{14}$') -or
            ($remoteId -and $remoteId -cnotmatch '^\d{14}$')) {
            throw "Supabase migration list has an invalid migration identifier at line $lineNumber."
        }
        if ($timestamp -cnotmatch '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$') {
            throw "Supabase migration list has an invalid timestamp or malformed row at line $lineNumber."
        }
        try {
            [void][datetime]::ParseExact(
                $timestamp,
                'yyyy-MM-dd HH:mm:ss',
                [System.Globalization.CultureInfo]::InvariantCulture
            )
        }
        catch {
            throw "Supabase migration list has an invalid timestamp or malformed row at line $lineNumber."
        }
        if (!$localId -and !$remoteId) {
            throw "Supabase migration list has a row with no migration identifier at line $lineNumber."
        }

        $rows.Add([pscustomobject]@{
            local = $localId
            remote = $remoteId
        })
    }

    if (!$hasHeader -or $rows.Count -eq 0) {
        throw 'Supabase migration list output did not match the supported pinned CLI table format.'
    }

    $localIds = @($rows | Where-Object { $_.local } | ForEach-Object { $_.local })
    $remoteIds = @($rows | Where-Object { $_.remote } | ForEach-Object { $_.remote })
    if (@($localIds | Sort-Object -Unique).Count -ne $localIds.Count -or
        @($remoteIds | Sort-Object -Unique).Count -ne $remoteIds.Count) {
        throw 'Supabase migration list contains duplicate local or remote migration identifiers.'
    }

    $localIds = @($localIds | Sort-Object)
    $expectedLocal = @($MigrationManifest.approved + $MigrationManifest.priorityMigrations + $MigrationManifest.priorityCustomizationMigrations + $MigrationManifest.excluded | ForEach-Object { $_.name.Substring(0, 14) } | Sort-Object -Unique)
    if (($localIds -join ',') -cne ($expectedLocal -join ',')) {
        throw 'Local CLI migration rows differ from the exact reviewed source manifest.'
    }

    $remoteIds = @($remoteIds | Sort-Object)
    $expectedNames = if ($Mode -ceq 'pre-recurrence') { @($MigrationManifest.pre) } elseif ($Mode -ceq 'priority-installed') { @($MigrationManifest.pre + $MigrationManifest.recurrence + @($MigrationManifest.priorityMigrations | ForEach-Object { $_.name })) } elseif ($Mode -ceq 'priority-customized') { @($MigrationManifest.pre + $MigrationManifest.recurrence + @($MigrationManifest.priorityMigrations | ForEach-Object { $_.name }) + @($MigrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })) } else { @($MigrationManifest.pre + $MigrationManifest.recurrence) }
    $expectedRemote = @($expectedNames | ForEach-Object { $_.Substring(0, 14) } | Sort-Object -Unique)
    if (($remoteIds -join ',') -cne ($expectedRemote -join ',')) {
        throw "The independently observed target migration baseline is not exactly '$Mode'; partial, unknown, and deferred states are rejected."
    }

    $availableNames = @($MigrationManifest.approved | ForEach-Object { $_.name })
    $priorityNames = @($MigrationManifest.priorityMigrations | ForEach-Object { $_.name })
    return [pscustomobject]@{
        mode = $Mode
        installedMigrationIds = $remoteIds
        installedMigrationNames = $expectedNames
        pendingApprovedMigrationNames = @($availableNames | Where-Object { $_ -notin $expectedNames })
        taskPriorityMigrationNames = $priorityNames
        pendingTaskPriorityMigrationNames = @($priorityNames | Where-Object { $_ -notin $expectedNames })
        taskPriorityCustomizationMigrationNames = @($MigrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })
        pendingTaskPriorityCustomizationMigrationNames = @($MigrationManifest.priorityCustomizationMigrations | Where-Object { $_.name -notin $expectedNames } | ForEach-Object { $_.name })
        excludedMigrationNames = @($MigrationManifest.excluded | ForEach-Object { $_.name })
        localMigrationIds = $localIds
    }
}

function Get-DataDumpCoverage([string]$Path, [string]$ExpectedMode) {
    $required = @(Get-ExpectedTables $ExpectedMode)
    $found = [System.Collections.Generic.List[string]]::new()
    $completed = $false
    $inCopy = $false
    $copyCount = 0
    $dumpHeaderSeen = $false
    $supabasePreambleSeen = $false
    $reader = [System.IO.StreamReader]::new($Path)
    $headerPattern = '^COPY\s+(?:"(?<schemaQuoted>[A-Za-z0-9_]+)"|(?<schemaPlain>[A-Za-z0-9_]+))\.(?:"(?<tableQuoted>[A-Za-z0-9_]+)"|(?<tablePlain>[A-Za-z0-9_]+))\s*\(\s*.+\s*\)\s+FROM\s+stdin;$'
    $footer = '-- PostgreSQL database dump complete'

    try {
        while (($line = $reader.ReadLine()) -ne $null) {
            if (!$dumpHeaderSeen) {
                if ([string]::IsNullOrWhiteSpace($line)) {
                    continue
                }
                if (!$supabasePreambleSeen) {
                    if ($line -ceq '-- PostgreSQL database dump') {
                        $dumpHeaderSeen = $true
                        continue
                    }
                    if ($line -ceq 'SET session_replication_role = replica;') {
                        $supabasePreambleSeen = $true
                        continue
                    }
                    throw 'Unsupported dump format: expected the pg_dump header or the supported Supabase replication-role preamble.'
                }
                if ($line -ceq '--') {
                    continue
                }
                if ($line -ceq '-- PostgreSQL database dump') {
                    $dumpHeaderSeen = $true
                    continue
                }
                throw 'Unsupported Supabase dump preamble before the PostgreSQL header.'
            }

            if ($inCopy) {
                if ($line -ceq '\.') {
                    $inCopy = $false
                }
                continue
            }

            if ($completed) {
                if ($line -ceq $footer) {
                    throw 'The dump contains more than one PostgreSQL completion marker.'
                }
                if ([string]::IsNullOrWhiteSpace($line) -or $line -ceq 'RESET ALL;' -or $line -cmatch '^\s*--' -or $line -cmatch '^\\unrestrict\s+\S+$') {
                    continue
                }
                throw 'Unexpected content follows the PostgreSQL completion marker.'
            }

            if ($line -match '^\s*COPY\b') {
                if ($line -cnotmatch $headerPattern) {
                    throw 'An unsupported COPY header was found; expected plain pg_dump COPY ... FROM stdin format.'
                }

                $schema = if ($Matches.schemaQuoted) { $Matches.schemaQuoted } else { $Matches.schemaPlain }
                $table = if ($Matches.tableQuoted) { $Matches.tableQuoted } else { $Matches.tablePlain }
                $tableName = "$schema.$table"
                if ($tableName -notin $required) {
                    throw "The dump contains an unexpected or unsupported table section: $tableName."
                }
                if ($tableName -in $found) {
                    throw "The dump contains a duplicate COPY section for $tableName."
                }

                $found.Add($tableName)
                $copyCount += 1
                $inCopy = $true
                continue
            }

            if ($line -ceq $footer) {
                if ($completed) {
                    throw 'The dump contains more than one PostgreSQL completion marker.'
                }
                $missingBeforeFooter = @($required | Where-Object { $_ -notin $found })
                if ($missingBeforeFooter.Count -gt 0) {
                    throw 'The PostgreSQL completion marker occurs before all expected COPY sections.'
                }
                $completed = $true
            }
        }
    }
    finally {
        $reader.Dispose()
    }

    if (!$dumpHeaderSeen) {
        throw 'Unsupported dump format: the PostgreSQL pg_dump header is missing.'
    }
    if ($inCopy) {
        throw 'The dump ends inside an unterminated COPY data section.'
    }
    if (!$completed) {
        throw 'The PostgreSQL completion marker is missing.'
    }

    $missing = @($required | Where-Object { $_ -notin $found })
    if ($missing.Count -gt 0 -or $copyCount -ne $required.Count) {
        throw "The dump does not contain exactly one section for every expected '$ExpectedMode' table."
    }

    return [pscustomobject]@{
        expectedMode = $ExpectedMode
        observedTables = @($found | Sort-Object)
        copySectionCount = $copyCount
        emptyTablesIncluded = $true
        completionMarkerAfterAllExpectedData = $true
        validation = 'plain PostgreSQL COPY framing passed; this is not a restore-fidelity test'
    }
}

function Confirm-ExpectedProjectRef([string]$ExpectedRef) {
    if ([Console]::IsInputRedirected) {
        throw 'Interactive target confirmation is required; no export was started.'
    }

    $typed = Read-Host "Verify the Dashboard target, then type $ExpectedRef to confirm"
    if ($typed -cne $ExpectedRef) {
        throw 'Target confirmation did not match; no export was started.'
    }
}

function Invoke-BackupNativeCommand([string]$Executable, [string[]]$Arguments) {
    try {
        $null = Get-Command -Name $Executable -ErrorAction Stop
    }
    catch {
        throw "Required backup command '$Executable' is unavailable."
    }

    $oldErrorActionPreference = $ErrorActionPreference
    $hadLastExitCode = $null -ne (Get-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue)
    $oldLastExitCode = if ($hadLastExitCode) { $global:LASTEXITCODE } else { $null }
    try {
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = $null
        try {
            $output = & $Executable @Arguments 2>$null
            $exitCode = $global:LASTEXITCODE
        }
        catch {
            throw "Failed to launch required backup command '$Executable'."
        }
    }
    finally {
        $ErrorActionPreference = $oldErrorActionPreference
        if ($hadLastExitCode) {
            $global:LASTEXITCODE = $oldLastExitCode
        }
        else {
            Remove-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
        }
    }

    if ($null -eq $exitCode -or [int]$exitCode -lt 0) {
        throw "Required backup command '$Executable' did not return a valid process exit code."
    }

    return [pscustomobject]@{
        Output = (@($output | ForEach-Object { [string]$_ }) -join "`n")
        ExitCode = [int]$exitCode
    }
}

function Invoke-BackupCli([string[]]$Arguments, [string]$Executable = 'pnpm') {
    $oldLocation = Get-Location
    $locationPushed = $false
    try {
        Push-Location -LiteralPath $script:BackupRootPath
        $locationPushed = $true
        $result = Invoke-BackupNativeCommand $Executable $Arguments
        if ($result.ExitCode -ne 0) {
            throw "Pinned CLI command failed with exit code $($result.ExitCode)."
        }
        return $result.Output
    }
    finally {
        if ($locationPushed) {
            Pop-Location
        }
        if ((Get-Location).Path -cne $oldLocation.Path) {
            Set-Location -LiteralPath $oldLocation.Path
        }
    }
}

function Get-LinkedProjectRef {
    $linkPath = Join-Path $script:BackupRootPath 'supabase\.temp\project-ref'
    if (!(Test-Path -LiteralPath $linkPath -PathType Leaf)) {
        throw 'No Supabase project link exists. Link and independently verify the intended project first.'
    }
    return (Get-Content -LiteralPath $linkPath -Raw).Trim()
}

function Assert-LinkedProjectRef([string]$ExpectedRef) {
    if ((Get-LinkedProjectRef) -cne $ExpectedRef) {
        throw 'The linked project changed or does not match the expected project reference.'
    }
}

function Get-JsonProperty($Object, [string]$Name) {
    if ($null -eq $Object -or $null -eq $Object.PSObject.Properties[$Name]) {
        throw "The backup manifest is missing required property '$Name'."
    }
    return $Object.PSObject.Properties[$Name].Value
}

function Assert-Manifest([string]$ManifestPath, [string]$DumpPath, [string]$ExpectedRef, [string]$ExpectedMode) {
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    if ((Get-JsonProperty $manifest 'manifestVersion') -ne 2 -or (Get-JsonProperty $manifest 'status') -cne 'complete_validated') {
        throw 'The manifest version or completion status is invalid.'
    }

    $target = Get-JsonProperty $manifest 'target'
    if ((Get-JsonProperty $target 'projectRef') -cne $ExpectedRef -or (Get-JsonProperty $target 'linkedRefMatched') -ne $true -or (Get-JsonProperty $target 'interactiveConfirmationMatched') -ne $true) {
        throw 'The manifest target identity or confirmation evidence does not match.'
    }

    $source = Get-JsonProperty $manifest 'source'
    if ((Get-JsonProperty $source 'commit') -notmatch '^[a-f0-9]{40}$' -or (Get-JsonProperty $source 'workingTreeCleanRelevant') -ne $true -or @((Get-JsonProperty $source 'relevantWorkingTreeDifferences')).Count -ne 0) {
        throw 'The manifest does not establish a clean exact source revision.'
    }
    if ((Get-JsonProperty $source 'migrationManifestSha256') -notmatch '^[a-f0-9]{64}$' -or (Get-JsonProperty $source 'pnpmVersion') -cne '9.15.9' -or (Get-JsonProperty $source 'supabaseCliVersion') -cne '2.120.0') {
        throw 'The manifest tool or migration source provenance is incomplete.'
    }

    $baseline = Get-JsonProperty $source 'targetMigrationBaseline'
    if ((Get-JsonProperty $baseline 'mode') -cne $ExpectedMode -or (Get-JsonProperty $baseline 'independentlyObservedBeforeAndAfter') -ne $true) {
        throw 'The manifest target migration baseline differs from the requested expected mode.'
    }
    $approvedEntries = @(Get-JsonProperty $source 'availableApprovedMigrations')
    $approvedNames = @($approvedEntries | ForEach-Object { [string](Get-JsonProperty $_ 'name') })
    $approvedHashes = @($approvedEntries | ForEach-Object { [string](Get-JsonProperty $_ 'sha256') })
    $migrationManifest = Get-ApprovedMigrationManifest
    $currentApprovedEntries = @($migrationManifest.approved)
    $historicalApprovedEntries = @($currentApprovedEntries[0..21])
    $isCurrentApprovedInventory = $approvedEntries.Count -eq $currentApprovedEntries.Count -and
        (@($approvedNames) -join "`n") -ceq (@($currentApprovedEntries | ForEach-Object { $_.name }) -join "`n") -and
        (@($approvedHashes) -join "`n") -ceq (@($currentApprovedEntries | ForEach-Object { $_.sha256 }) -join "`n")
    $isHistoricalApprovedInventory = $approvedEntries.Count -eq $historicalApprovedEntries.Count -and
        (@($approvedNames) -join "`n") -ceq (@($historicalApprovedEntries | ForEach-Object { $_.name }) -join "`n") -and
        (@($approvedHashes) -join "`n") -ceq (@($historicalApprovedEntries | ForEach-Object { $_.sha256 }) -join "`n")
    if ((!$isCurrentApprovedInventory -and !$isHistoricalApprovedInventory) -or
        ($approvedHashes | Where-Object { $_ -notmatch '^[a-f0-9]{64}$' }).Count -gt 0) {
        throw 'The manifest approved migration inventory is neither the current reviewed set nor its exact 22-file historical prefix.'
    }
    $approvedCanonical = ($approvedEntries | ForEach-Object { "$($_.name):$($_.sha256)" }) -join "`n"
    $approvedHasher = [System.Security.Cryptography.SHA256]::Create()
    try {
        $approvedManifestHash = ([BitConverter]::ToString($approvedHasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($approvedCanonical)))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $approvedHasher.Dispose()
    }
    if ($approvedManifestHash -cne [string](Get-JsonProperty $source 'migrationManifestSha256')) {
        throw 'The approved migration source hashes do not match their manifest digest.'
    }
    $priorityEntries = @(Get-JsonProperty $source 'availableTaskPriorityMigrations')
    if ($priorityEntries.Count -ne 1 -or
        (Get-JsonProperty $priorityEntries[0] 'name') -cne [string]$migrationManifest.priorityMigrations[0].name -or
        (Get-JsonProperty $priorityEntries[0] 'sha256') -cne [string]$migrationManifest.priorityMigrations[0].sha256) {
        throw 'The manifest task-priority migration evidence does not match its reviewed additive migration.'
    }
    $customizationEntries = @(Get-JsonProperty $source 'availableTaskPriorityCustomizationMigrations')
    if ($customizationEntries.Count -ne 1 -or
        (Get-JsonProperty $customizationEntries[0] 'name') -cne [string]$migrationManifest.priorityCustomizationMigrations[0].name -or
        (Get-JsonProperty $customizationEntries[0] 'sha256') -cne [string]$migrationManifest.priorityCustomizationMigrations[0].sha256) {
        throw 'The manifest task-priority customization migration evidence does not match its reviewed additive migration.'
    }
    $excludedEntries = @((Get-JsonProperty $source 'excludedMigrations'))
    if ($excludedEntries.Count -ne 1 -or
        (Get-JsonProperty $excludedEntries[0] 'name') -cne [string]$migrationManifest.excluded[0].name -or
        (Get-JsonProperty $excludedEntries[0] 'sha256') -cne [string]$migrationManifest.excluded[0].sha256) {
        throw 'The manifest deferred/excluded migration evidence does not match the reviewed exclusion.'
    }

    $approvedBaselineNames = if ($ExpectedMode -ceq 'pre-recurrence') { $approvedNames[0..7] } else { $approvedNames }
    if ($ExpectedMode -ceq 'priority-installed' -or $ExpectedMode -ceq 'priority-customized') {
        $approvedBaselineNames = @($approvedBaselineNames + $migrationManifest.priorityMigrations[0].name)
    }
    if ($ExpectedMode -ceq 'priority-customized') {
        $approvedBaselineNames = @($approvedBaselineNames + $migrationManifest.priorityCustomizationMigrations[0].name)
    }
    $pendingBaselineNames = @($approvedNames | Where-Object { $_ -notin $approvedBaselineNames })
    $customizationNames = @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })
    $pendingCustomizationNames = @($customizationNames | Where-Object { $_ -notin $approvedBaselineNames })
    $actualInstalledNames = @((Get-JsonProperty $baseline 'installedMigrationNames'))
    $actualPendingNames = @((Get-JsonProperty $baseline 'pendingApprovedMigrationNames'))
    $actualPendingCustomizationNames = @((Get-JsonProperty $baseline 'pendingTaskPriorityCustomizationMigrationNames'))
    $actualInstalledIds = @((Get-JsonProperty $baseline 'installedMigrationIds'))
    $expectedInstalledIds = @($approvedBaselineNames | ForEach-Object { $_.Substring(0, 14) })
    $excludedNames = @((Get-JsonProperty $baseline 'excludedMigrationNames'))
    $requiredInstalledCount = if ($ExpectedMode -ceq 'pre-recurrence') { 8 } elseif ($ExpectedMode -ceq 'priority-installed') { $approvedNames.Count + 1 } elseif ($ExpectedMode -ceq 'priority-customized') { $approvedNames.Count + 2 } else { $approvedNames.Count }
    $requiredPendingCount = if ($ExpectedMode -ceq 'priority-installed' -or $ExpectedMode -ceq 'priority-customized') { 0 } else { $approvedNames.Count - $requiredInstalledCount }
    if ($actualInstalledNames.Count -ne $requiredInstalledCount -or $actualPendingNames.Count -ne $requiredPendingCount -or
        (@($actualInstalledNames | Sort-Object) -join ',') -cne (@($approvedBaselineNames | Sort-Object) -join ',') -or
        (@($actualPendingNames | Sort-Object) -join ',') -cne (@($pendingBaselineNames | Sort-Object) -join ',') -or
        (@($actualPendingCustomizationNames | Sort-Object) -join ',') -cne (@($pendingCustomizationNames | Sort-Object) -join ',') -or
        (@($actualInstalledIds | Sort-Object) -join ',') -cne (@($expectedInstalledIds | Sort-Object) -join ',') -or
        (@($excludedNames | Sort-Object) -join ',') -cne '20261109060000_add_private_task_broadcast.sql') {
        throw "The manifest migration baseline counts are invalid for '$ExpectedMode' (installed names/IDs $($actualInstalledNames.Count)/$($actualInstalledIds.Count), pending $($actualPendingNames.Count), expected installed $requiredInstalledCount, pending $requiredPendingCount)."
    }

    $schemaCoverage = Get-JsonProperty $manifest 'schemaCoverage'
    if ((Get-JsonProperty $schemaCoverage 'expectedMode') -cne $ExpectedMode -or
        (Get-JsonProperty $schemaCoverage 'emptyTablesIncluded') -ne $true) {
        throw 'The manifest expected schema mode differs from the requested mode.'
    }

    $dump = Get-JsonProperty $manifest 'databaseDump'
    if ((Get-JsonProperty $dump 'file') -cne 'application-data.sql' -or (Get-JsonProperty $dump 'postgresCompletionMarker') -ne $true -or (Get-JsonProperty $dump 'structuralValidation') -cne 'passed') {
        throw 'The manifest dump structural validation is incomplete.'
    }
    if (!(Test-Path -LiteralPath $DumpPath -PathType Leaf)) {
        throw 'The manifest SQL dump file does not exist.'
    }
    $item = Get-Item -LiteralPath $DumpPath
    $hash = (Get-FileHash -LiteralPath $DumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($item.Length -ne [long](Get-JsonProperty $dump 'bytes') -or $hash -cne [string](Get-JsonProperty $dump 'sha256')) {
        throw 'The SQL size or SHA-256 does not match the manifest.'
    }

    $coverage = Get-DataDumpCoverage $DumpPath $ExpectedMode
    $expected = @(Get-ExpectedTables $ExpectedMode | Sort-Object)
    $observed = @((Get-JsonProperty $schemaCoverage 'observedTables') | Sort-Object)
    if ((@((Get-JsonProperty $schemaCoverage 'expectedTables') | Sort-Object) -join ',') -cne ($expected -join ',') -or
        ($observed -join ',') -cne ($coverage.observedTables -join ',') -or
        (Get-JsonProperty $schemaCoverage 'copySectionCount') -ne $coverage.copySectionCount) {
        throw 'Dump schema coverage does not agree with the independently recorded expectation.'
    }

    return $manifest
}

function Write-FailureManifest([string]$Directory, [string]$ProjectRef, [string]$Mode, [string]$Failure) {
    if (!(Test-Path -LiteralPath $Directory -PathType Container)) {
        return
    }

    [ordered]@{
        manifestVersion = 2
        status = 'failed_or_partial'
        createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        target = [ordered]@{ projectRef = $ProjectRef; expectedSchemaMode = $Mode }
        error = $Failure
        restorePermitted = $false
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Directory 'backup-manifest.failed.json') -Encoding UTF8
}

function Publish-BackupDirectory([string]$PartialDirectory, [string]$CompletedDirectory) {
    Move-Item -LiteralPath $PartialDirectory -Destination $CompletedDirectory -ErrorAction Stop
}

function Invoke-BackupExport([string]$ProjectRef, [string]$Mode, [string]$OutputRoot) {
    $repositoryRoot = $script:BackupRootPath
    $migrationManifest = Get-ApprovedMigrationManifest
    $source = Get-SourceProvenance $migrationManifest

    Assert-LinkedProjectRef $ProjectRef
    Confirm-ExpectedProjectRef $ProjectRef

    $packageManagerVersion = (Invoke-BackupCli @('--version')).Trim()
    $cliVersion = (Invoke-BackupCli @('exec', 'supabase', '--version')).Trim()
    if ($packageManagerVersion -cne '9.15.9' -or $cliVersion -cne '2.120.0') {
        throw 'The actual pnpm/Supabase versions do not match the locked versions 9.15.9 and 2.120.0.'
    }

    Assert-LinkedProjectRef $ProjectRef
    $modeArgs = @('exec', 'supabase', 'migration', 'list', '--linked', '--workdir', $repositoryRoot)
    $baselineBefore = Get-MigrationBaseline (Invoke-BackupCli $modeArgs) $migrationManifest $Mode
    $timestamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss')
    $uniqueId = [guid]::NewGuid().ToString('N')
    $partialDirectory = Join-Path $OutputRoot ".partial-$timestamp-$uniqueId"
    $completedDirectory = Join-Path $OutputRoot "app-data-$timestamp-$uniqueId"
    $dumpPath = Join-Path $partialDirectory 'application-data.sql'
    New-Item -ItemType Directory -Path $partialDirectory -ErrorAction Stop | Out-Null

    try {
        Assert-LinkedProjectRef $ProjectRef
        $selectedSchemas = if ($Mode -ceq 'pre-recurrence') {
            'public,project_hierarchy_private'
        }
        else {
            'public,project_hierarchy_private,recurrence_private'
        }
        $dumpArgs = @(
            'exec', 'supabase', 'db', 'dump', '--linked', '--data-only',
            '--schema', $selectedSchemas,
            '--use-copy', '--file', $dumpPath, '--workdir', $repositoryRoot
        )
        if ($Mode -ceq 'recurrence-installed' -or $Mode -ceq 'priority-installed' -or $Mode -ceq 'priority-customized') {
            $dumpArgs += @('--exclude', 'recurrence_private.conversion_controls')
        }
        [void](Invoke-BackupCli $dumpArgs)
        Assert-LinkedProjectRef $ProjectRef

        $baselineAfter = Get-MigrationBaseline (Invoke-BackupCli $modeArgs) $migrationManifest $Mode
        if (($baselineBefore.installedMigrationIds -join ',') -cne ($baselineAfter.installedMigrationIds -join ',')) {
            throw 'The target migration history changed during export; schema changes must not overlap a backup.'
        }
        $sourceAfter = Get-SourceProvenance (Get-ApprovedMigrationManifest)
        if ($sourceAfter.commit -cne $source.commit -or $sourceAfter.migrationManifestSha256 -cne $source.migrationManifestSha256) {
            throw 'Migration or backup-tool source changed during export.'
        }

        $coverage = Get-DataDumpCoverage $dumpPath $Mode
        $info = Get-Item -LiteralPath $dumpPath
        $hash = (Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
        $manifest = [ordered]@{
            manifestVersion = 2
            status = 'complete_validated'
            createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
            target = [ordered]@{
                projectRef = $ProjectRef
                linkedRefMatched = $true
                interactiveConfirmationMatched = $true
            }
            source = $source + [ordered]@{
                targetMigrationBaseline = [ordered]@{
                    mode = $Mode
                    availableApprovedMigrationNames = @($migrationManifest.approved | ForEach-Object { $_.name })
                    availableTaskPriorityMigrationNames = @($migrationManifest.priorityMigrations | ForEach-Object { $_.name })
                    availableTaskPriorityCustomizationMigrationNames = @($migrationManifest.priorityCustomizationMigrations | ForEach-Object { $_.name })
                    installedMigrationIds = @($baselineBefore.installedMigrationIds)
                    installedMigrationNames = @($baselineBefore.installedMigrationNames)
                    pendingApprovedMigrationNames = @($baselineBefore.pendingApprovedMigrationNames)
                    pendingTaskPriorityMigrationNames = @($baselineBefore.pendingTaskPriorityMigrationNames)
                    pendingTaskPriorityCustomizationMigrationNames = @($baselineBefore.pendingTaskPriorityCustomizationMigrationNames)
                    excludedMigrationNames = @($baselineBefore.excludedMigrationNames)
                    independentlyObservedBeforeAndAfter = $true
                }
                pnpmVersion = $packageManagerVersion
                supabaseCliVersion = $cliVersion
            }
            schemaCoverage = [ordered]@{
                expectedMode = $Mode
                expectedTables = @(Get-ExpectedTables $Mode | Sort-Object)
                observedTables = @($coverage.observedTables)
                copySectionCount = $coverage.copySectionCount
                emptyTablesIncluded = $true
            }
            databaseDump = [ordered]@{
                file = 'application-data.sql'
                format = 'plain PostgreSQL SQL, data-only COPY'
                bytes = $info.Length
                sha256 = $hash
                postgresCompletionMarker = $true
                structuralValidation = 'passed'
            }
            excludedManagedState = @('auth', 'storage objects and file bytes', 'project settings', 'Cron jobs and secrets')
            validation = [ordered]@{
                targetPreflight = 'passed'
                expectedMigrationBaseline = 'passed before and after export'
                exactSourceManifest = 'passed'
                requiredCopySections = 'passed'
                copySectionTerminations = 'passed'
                footerPosition = 'passed'
                fileNonEmpty = if ($info.Length -gt 0) { 'passed' } else { 'failed' }
                restoreRehearsal = 'separate verification layer'
            }
        }
        $manifestPath = Join-Path $partialDirectory 'backup-manifest.json'
        $manifest | ConvertTo-Json -Depth 16 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
        [void](Assert-Manifest $manifestPath $dumpPath $ProjectRef $Mode)
        Publish-BackupDirectory $partialDirectory $completedDirectory
        Write-Host "Validated application-data backup created: $completedDirectory"
        Get-Item -LiteralPath (Join-Path $completedDirectory 'application-data.sql') |
            Select-Object Name, Length, LastWriteTimeUtc
        Write-Host 'Manifest hashes and structural checks do not encrypt or authenticate storage.'
    }
    catch {
        $completedManifestPath = Join-Path $partialDirectory 'backup-manifest.json'
        if (Test-Path -LiteralPath $completedManifestPath -PathType Leaf) {
            Remove-Item -LiteralPath $completedManifestPath -Force
        }
        Write-FailureManifest $partialDirectory $ProjectRef $Mode $_.Exception.Message
        throw
    }
}

function Invoke-BackupTool {
    switch ($PSCmdlet.ParameterSetName) {
        'Validate' {
            if (!(Test-Path -LiteralPath $ValidateDumpPath -PathType Leaf)) {
                throw 'The requested dump does not exist.'
            }
            Get-DataDumpCoverage (Resolve-Path -LiteralPath $ValidateDumpPath).Path $ExpectedSchemaMode | ConvertTo-Json -Depth 5
            break
        }
        'Verify' {
            if (!(Test-Path -LiteralPath $VerifyBackupDirectory -PathType Container)) {
                throw 'Backup directory does not exist.'
            }
            if ((Split-Path -Leaf (Resolve-Path -LiteralPath $VerifyBackupDirectory).Path) -notlike 'app-data-*') {
                throw 'Only a completed app-data-* directory can be verified as restorable.'
            }
            $manifestPath = Join-Path $VerifyBackupDirectory 'backup-manifest.json'
            $dumpPath = Join-Path $VerifyBackupDirectory 'application-data.sql'
            [void](Assert-Manifest $manifestPath $dumpPath $ExpectedProjectRef $ExpectedSchemaMode)
            Write-Host 'Backup verification passed: target, source provenance, expected baseline, COPY framing, size, SHA-256, and schema coverage.'
            break
        }
        default {
            Invoke-BackupExport $ExpectedProjectRef $ExpectedSchemaMode $BackupRoot
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-BackupTool
}
